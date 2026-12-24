import DefaultStrategy, { ISerializedSyncProcess , actionConcurrency } from './Default'
import Diff, { Action, ActionType, PlanRevert, PlanStage1, PlanStage3, ReorderAction } from '../Diff'
import * as Parallel from 'async-parallel'
import Mappings, { MappingSnapshot } from '../Mappings'
import { Folder, ItemLocation, TItem, TItemLocation, TOppositeLocation } from '../Tree'
import Logger from '../Logger'
import { CancelledSyncError } from '../../errors/Error'
import TResource from '../interfaces/Resource'
import Scanner, { ScanResult } from '../Scanner'
import { yieldToEventLoop } from '../yieldToEventLoop'

export default class UnidirectionalSyncProcess extends DefaultStrategy {
  protected direction: TItemLocation
  protected scanResult: ScanResult<TItemLocation, TItemLocation>
  protected revertPlan: PlanStage1<
    TItemLocation,
    TOppositeLocation<TItemLocation>
  > = null
  protected revertDonePlan: PlanRevert<
    TItemLocation,
    TOppositeLocation<TItemLocation>
  > = null
  protected revertReorders: Diff<
    TItemLocation,
    TOppositeLocation<TItemLocation>,
    ReorderAction<TItemLocation, TOppositeLocation<TItemLocation>>
  > = null

  setDirection(direction: TItemLocation): void {
    this.direction = direction
  }

  getMembersToPersist() {
    const members = []
    // scanResult.REORDER is consumed by executeRevert (stage 1) and again
    // when building revertReorders (start of stage 2). Keep persisting it
    // until revertReorders is set, otherwise resume between those points
    // throws TypeError on this.scanResult.REORDER (the line-169 guard does
    // not recompute scanResult when revertPlan is already present).
    if (!this.revertReorders) {
      members.push('scanResult')
    }

    // Stage 1 -- needed until stage 2 has begun (see Default#getMembersToPersist
    // for why this doesn't go by actionsDone)
    if (!this.revertReorders) {
      members.push('revertPlan')
      members.push('revertDonePlan')
    }

    // Stage 2
    members.push('revertReorders')

    members.push('direction')
    return members
  }

  async setProgress(json: any) {
    if (json.serverTreeRoot) {
      this.serverTreeRoot = Folder.hydrate(json.serverTreeRoot)
      delete json.serverTreeRoot
    }
    if (json.localTreeRoot) {
      this.localTreeRoot = Folder.hydrate(json.localTreeRoot)
      delete json.localTreeRoot
    }
    if (json.cacheTreeRoot) {
      this.cacheTreeRoot = Folder.hydrate(json.cacheTreeRoot)
      delete json.cacheTreeRoot
    }
    for (const member of Object.keys(json)) {
      if (json[member] === null || typeof json[member] === 'undefined') {
        // Not computed yet at the interrupt point, e.g. revertPlan while the
        // sync was still scanning; sync() computes it on resume
        this[member] = json[member]
      } else if (
        member.toLowerCase().includes('scanresult') ||
        member.toLowerCase().includes('plan')
      ) {
        this[member] = {
          CREATE: await Diff.fromJSONAsync(json[member].CREATE),
          UPDATE: await Diff.fromJSONAsync(json[member].UPDATE),
          MOVE: await Diff.fromJSONAsync(json[member].MOVE),
          REMOVE: await Diff.fromJSONAsync(json[member].REMOVE),
          REORDER: await Diff.fromJSONAsync(json[member].REORDER),
        }
      } else if (member.toLowerCase().includes('reorders')) {
        this[member] = await Diff.fromJSONAsync(json[member])
      } else {
        this[member] = json[member]
      }
    }
    // See Default#setProgress: a committed continuation must not execute the
    // server side of the plan again.
    this.serverCommitted = Boolean(this.committedRevision)
  }

  /**
   * Forget the mappings of slave items that don't exist any more.
   *
   * The slave side is overwritten from the master here, so a mapping whose
   * slave item is gone (it was deleted between syncs) has nothing left to say
   * -- but it still claims the master item as taken, and that claim outlives
   * the item: Scanner#addMapping's callers refuse to bind a master item that
   * already maps elsewhere (Mappings#wouldEvictUnrelatedMapping), so when the
   * item is re-created here -- in a bulk import, whose sub scanner is what
   * records the mappings of everything it imported -- the re-created item
   * stays unmapped and the dangling mapping survives. Anything that maps into
   * the slave afterwards then aims at the deleted item: a MOVE into it fails
   * the whole sync with 'Folder to move into doesn't exist'.
   */
  async dropMappingsOfVanishedSlaveItems(): Promise<void> {
    const slaveTree =
      this.direction === ItemLocation.SERVER
        ? this.serverTreeRoot
        : this.localTreeRoot
    const slaveIsLocal = this.direction === ItemLocation.LOCAL
    const snapshot = this.mappings.getSnapshot()
    const slaveToMaster = slaveIsLocal
      ? snapshot.LocalToServer
      : snapshot.ServerToLocal
    // One walk of the tree rather than the one Folder#findFolder falls back to
    // for every single mapping -- the tree carries no index of its own here
    const slaveIndex = DefaultStrategy.indexTree(slaveTree as Folder<TItemLocation>)

    let dropped = 0
    for (const [slaveId, masterId] of Object.entries(slaveToMaster.folder)) {
      if (slaveIndex.folder.has(String(slaveId))) {
        continue
      }
      dropped++
      await this.mappings.removeFolder(
        slaveIsLocal
          ? { localId: slaveId, remoteId: masterId }
          : { localId: masterId, remoteId: slaveId }
      )
    }
    for (const [slaveId, masterId] of Object.entries(slaveToMaster.bookmark)) {
      if (slaveIndex.bookmark.has(String(slaveId))) {
        continue
      }
      dropped++
      await this.mappings.removeBookmark(
        slaveIsLocal
          ? { localId: slaveId, remoteId: masterId }
          : { localId: masterId, remoteId: slaveId }
      )
    }
    Logger.log(
      'Unidirectional: Dropped ' + dropped + ' mappings of vanished ' + this.direction + ' items'
    )
  }

  async getDiff(): Promise<ScanResult<TItemLocation, TItemLocation>> {
    const mappingsSnapshot = this.mappings.getSnapshot()

    const slaveTree =
      this.direction === ItemLocation.SERVER
        ? this.serverTreeRoot
        : this.localTreeRoot
    const masterTree =
      this.direction === ItemLocation.SERVER
        ? this.localTreeRoot
        : this.serverTreeRoot
    const scanner = new Scanner(
      this.mappings,
      slaveTree,
      masterTree,
      // We can't rely on a cacheTree, thus we have to accept canMergeWith results as well
      (slaveItem, masterItem) => {
        const localItem =
          this.direction === ItemLocation.SERVER ? masterItem : slaveItem
        const serverItem =
          this.direction === ItemLocation.SERVER ? slaveItem : masterItem
        if (localItem.type !== serverItem.type) {
          return false
        }
        // If a bookmark's URL has changed we want to recreate it instead of updating it, because of Nextcloud Bookmarks' uniqueness constraints
        if (
          serverItem.type === 'bookmark' &&
          localItem.type === 'bookmark' &&
          serverItem.url !== localItem.url
        ) {
          return false
        }
        if (serverItem.canMergeWith(localItem)) {
          return true
        }
        if (Mappings.mappable(mappingsSnapshot, serverItem, localItem)) {
          return true
        }
        return false
      },
      this.hashSettings,
      false,
      false,
      true
    )
    Logger.log(
      'Unidirectional: Calculating the diff between local and server trees'
    )
    const scanResult = await scanner.run()

    return scanResult
  }

  async loadChildren(
    serverTreeRoot: Folder<typeof ItemLocation.SERVER>
  ): Promise<void> {
    Logger.log('Unidirectional: Loading whole tree')
    serverTreeRoot.children = (
      await this.server.getBookmarksTree(true)
    ).children
    serverTreeRoot.invalidateHash()
  }

  getPendingChanges(): { local: number, server: number } {
    const count = DefaultStrategy.countPlannedChanges(this.revertPlan)
    return this.direction === ItemLocation.SERVER
      ? { local: 0, server: count }
      : { local: count, server: 0 }
  }

  async sync(): Promise<void> {
    this.queueProgressUpdate(0.15, 0)

    this.masterLocation =
      this.direction === ItemLocation.SERVER
        ? ItemLocation.LOCAL
        : ItemLocation.SERVER
    await this.prepareSync()

    this.queueProgressUpdate(0.35, 0)

    if (this.canceled) {
      throw new CancelledSyncError()
    }

    this.logTrees()

    let target: TResource<TItemLocation>
    if (this.direction === ItemLocation.SERVER) {
      target = this.server
    } else {
      target = this.localTree
      // The server is the master and gets no changes from this strategy, but a
      // staged backend may still have to write its file: ids it derived for
      // items that had none (mustPersistDerivedIds), an unencrypted file to
      // encrypt, a missing file to create. Commit before the first local
      // action, as Default does -- which is also what lets Account persist
      // progress during the revert plan (see Account#canPersistProgress). A
      // check (planOnly) never writes, and a resumed run committed already.
      if (!this.serverCommitted && !this.planOnly) {
        await this.commitServer()
      }
    }

    if (this.revertReorders) {
      // Resumed from a continuation persisted while the reorderings were being
      // executed: the revert plan is done, and the continuation holds nothing
      // else any more (see getMembersToPersist). Scanning again from here would
      // execute a revert of its own -- whose reorders then lose out to the
      // stored ones.
      Logger.log('Resuming with the reorderings, the revert plan has been executed')
      if ('orderFolder' in target) {
        if (this.direction === ItemLocation.SERVER) {
          // The server is the slave here, so its reordering is a server
          // change: make it durable before the sync is done (the local tree is
          // the master and is never touched by this strategy).
          await this.executeServerReorders(this.revertReorders)
        } else {
          await this.executeReorderings(target, this.revertReorders)
        }
      } else if (this.direction === ItemLocation.SERVER) {
        await this.commitServer()
      }
      this.throttledProgressCb.cancel()
      return
    }

    if (!this.scanResult && !this.revertPlan) {
      await this.dropMappingsOfVanishedSlaveItems()
      this.scanResult = await this.getDiff()
      this.logPlan('scanResult', this.scanResult)
      this.queueProgressUpdate(0.45, 0)
    }

    if (this.canceled) {
      throw new CancelledSyncError()
    }

    // First revert slave modifications

    if (!this.revertPlan) {
      this.revertPlan = await this.revertDiff(this.scanResult, this.direction)
      this.logPlan('revertPlan', this.revertPlan)
    }

    if (this.canceled) {
      throw new CancelledSyncError()
    }

    if (this.planOnly) {
      Logger.log('Only checking for changes, stopping before executing anything')
      return
    }

    if (!this.actionsPlanned && this.revertPlan) {
      this.actionsPlanned = Object.values(this.revertPlan).reduce(
        (acc, diff) => diff.getActions().length + acc,
        0
      )
    }

    if (this.revertPlan) {
      if (this.direction === ItemLocation.LOCAL) {
        await this.applyDeletionFailsafe(
          ItemLocation.LOCAL,
          this.localTreeRoot,
          this.revertPlan.REMOVE
        )
        await this.applyAdditionFailsafe(
          ItemLocation.LOCAL,
          this.localTreeRoot,
          this.revertPlan.CREATE
        )
      } else {
        await this.applyDeletionFailsafe(
          ItemLocation.SERVER,
          this.serverTreeRoot,
          this.revertPlan.REMOVE
        )
        await this.applyAdditionFailsafe(
          ItemLocation.SERVER,
          this.serverTreeRoot,
          this.revertPlan.CREATE
        )
      }
    }

    if (this.canceled) {
      throw new CancelledSyncError()
    }

    if (this.revertPlan) {
      Logger.log('Executing ' + this.direction + ' revert plan')

      if (!this.revertDonePlan) {
        this.revertDonePlan = {
          CREATE: new Diff(),
          UPDATE: new Diff(),
          MOVE: new Diff(),
          REMOVE: new Diff(),
          REORDER: new Diff(),
        }
      }

      await this.executeRevert(
        target,
        this.revertPlan,
        this.direction,
        this.revertDonePlan,
        this.scanResult.REORDER
      )
    }

    if (this.direction === ItemLocation.LOCAL) {
      this.revertDonePlan.REMOVE.getActions().forEach((action) =>
        this.removeMapping(this.localTree, action.payload)
      )
    } else {
      this.revertDonePlan.REMOVE.getActions().forEach((action) =>
        this.removeMapping(this.server, action.payload)
      )
    }

    if ('orderFolder' in target && !this.revertReorders) {
      const mappingsSnapshot = this.mappings.getSnapshot()
      Logger.log('Mapping reorderings')
      this.revertReorders = this.scanResult.REORDER.map(
        mappingsSnapshot,
        this.direction
      )
    }

    if (this.revertReorders && 'orderFolder' in target) {
      if (this.direction === ItemLocation.SERVER) {
        // The server is the slave: everything this sync changed lives there.
        // Commit it only now, with the reorderings included, and before a
        // resume could mistake the plan for still pending.
        await this.executeServerReorders(this.revertReorders)
      } else {
        await this.executeReorderings(target, this.revertReorders)
      }
    } else if (this.direction === ItemLocation.SERVER) {
      await this.commitServer()
    }

    this.throttledProgressCb.cancel()
  }

  async revertDiff<L1 extends TItemLocation, L2 extends TItemLocation>(
    scanResult: ScanResult<L2, L1>,
    targetLocation: L1
  ): Promise<PlanRevert<L1, L2>> {
    const mappingsSnapshot = this.mappings.getSnapshot()

    const slavePlan: PlanRevert<L1, L2> = {
      CREATE: new Diff(),
      UPDATE: new Diff(),
      MOVE: new Diff(),
      REMOVE: new Diff(),
      REORDER: scanResult.REORDER.clone(),
    }

    // Prepare slave plan for matching master state

    await Parallel.each(
      scanResult.CREATE.getActions(),
      async(action) => {
        // recreate it on slave resource otherwise
        const payload = await this.translateCompleteItem(
          action.payload,
          mappingsSnapshot,
          targetLocation
        )
        const oldItem = action.payload
        payload.createIndex()
        oldItem.createIndex()

        slavePlan.CREATE.commit({
          ...action,
          type: ActionType.CREATE,
          payload,
          oldItem,
        })
      },
      actionConcurrency()
    )

    await Parallel.each(
      scanResult.REMOVE.getActions(),
      async(action) => {
        slavePlan.REMOVE.commit({ ...action, type: ActionType.REMOVE })
      },
      actionConcurrency()
    )

    await Parallel.each(
      scanResult.UPDATE.getActions(),
      async(action) => {
        const payload = action.payload.cloneWithLocation(
          false,
          action.oldItem.location
        )
        payload.id = action.oldItem.id
        payload.parentId = action.oldItem.parentId

        const oldItem = action.oldItem.cloneWithLocation(
          false,
          action.payload.location
        )
        oldItem.id = action.payload.id
        oldItem.parentId = action.payload.parentId
        slavePlan.UPDATE.commit({ type: ActionType.UPDATE, payload, oldItem })
      },
      actionConcurrency()
    )

    await Parallel.each(
      scanResult.MOVE.getActions(),
      async(action) => {
        const payload = action.payload.clone(false)
        slavePlan.MOVE.commit({ type: ActionType.MOVE, payload }) // no oldItem, because we want to map the id after having executed the CREATEs
      },
      actionConcurrency()
    )

    return slavePlan
  }

  // Remap the root's id/parentId into fakeLocation's space and renumber each
  // descendant's parentId to chain through the in-place tree. Descendant *ids*
  // are intentionally left in their source coordinate system — executeCreate's
  // sub-CREATE recursion (Default#executeCreate) cross-references
  // payload.children[i].id against the oldItem committed alongside this payload
  // (see callsite in revertDiff), which is the original source-space tree.
  private async translateCompleteItem<
    L1 extends TItemLocation,
    L2 extends TItemLocation
  >(item: TItem<L1>, mappingsSnapshot: MappingSnapshot, fakeLocation: L2) {
    // restampTree (not restampRoot): this plan skips Diff#map and lands directly
    // in executeCreate, whose bulk-import sub-CREATE loop calls mapParentId on
    // every descendant. That call must short-circuit (item.location === target)
    // so it preserves the parentId chain assigned in the traverse below;
    // restampRoot would let it do a real lookup and clobber those parentIds.
    const newItem = item.restampTree(false, fakeLocation)
    newItem.id = Mappings.mapId(mappingsSnapshot, item, fakeLocation)
    newItem.parentId = Mappings.mapParentId(
      mappingsSnapshot,
      item,
      fakeLocation
    )
    if (newItem instanceof Folder) {
      await newItem.traverse(async(child, parentFolder) => {
        child.parentId = parentFolder.id
      })
      newItem.createIndex()
    } else {
      newItem.createIndex()
    }
    return newItem
  }

  async executeRevert<L1 extends TItemLocation>(
    resource: TResource<L1>,
    planRevert: PlanRevert<L1, TOppositeLocation<L1>>,
    targetLocation: L1,
    donePlan: PlanStage3<TOppositeLocation<L1>, TItemLocation, L1>,
    reorders: Diff<
      TOppositeLocation<L1>,
      TItemLocation,
      ReorderAction<TOppositeLocation<L1>, TItemLocation>
    >
  ): Promise<void> {
    Logger.log('Executing revert plan for ' + targetLocation)

    let createActions = planRevert.CREATE.getActions()
    while (createActions.length > 0) {
      Logger.log(targetLocation + ': executing CREATEs')
      await Parallel.each(
        createActions,
        (action) =>
          this.executeCreate(
            resource,
            action,
            targetLocation,
            planRevert.CREATE,
            reorders,
            donePlan
          ),
        actionConcurrency()
      )
      createActions = planRevert.CREATE.getActions()

      if (this.canceled) {
        throw new CancelledSyncError()
      }
    }

    Logger.log(targetLocation + ': executing UPDATEs')

    await Parallel.each(
      planRevert.UPDATE.getActions(),
      (action) =>
        this.executeUpdate(
          resource,
          action,
          targetLocation,
          planRevert.UPDATE,
          donePlan
        ),
      actionConcurrency()
    )

    if (this.canceled) {
      throw new CancelledSyncError()
    }

    const mappingsSnapshot = this.mappings.getSnapshot()
    // TODO: Store this in continuation
    const mappedMoves = planRevert.MOVE.map(mappingsSnapshot, targetLocation)

    if (this.canceled) {
      throw new CancelledSyncError()
    }

    const batches = Diff.sortMoves(
      mappedMoves.getActions(),
      this.getTargetTree(targetLocation)
    )

    if (this.canceled) {
      throw new CancelledSyncError()
    }

    Logger.log(targetLocation + ': executing MOVEs')
    await Parallel.each(
      batches,
      (batch) =>
        Parallel.each(
          batch,
          (action) => {
            return this.executeUpdate(
              resource,
              action,
              targetLocation,
              mappedMoves,
              donePlan
            )
          },
          actionConcurrency()
        ),
      1
    )

    if (this.canceled) {
      throw new CancelledSyncError()
    }

    Logger.log(targetLocation + ': executing REMOVEs')
    await Parallel.each(
      planRevert.REMOVE.getActions(),
      (action) => {
        return this.executeRemove(
          resource,
          action,
          targetLocation,
          planRevert.REMOVE,
          donePlan
        )
      },
      actionConcurrency()
    )
  }

  protected getStrategyName(): ISerializedSyncProcess['strategy'] {
    return 'unidirectional'
  }

  async toJSONAsync(): Promise<ISerializedSyncProcess> {
    if (!this.staticContinuation) {
      this.staticContinuation = {
        // Do not store these as the continuation size can get huge otherwise
        localTreeRoot: null,
        cacheTreeRoot: null,
        serverTreeRoot: null,
      }
    }
    const membersToPersist = this.getMembersToPersist()
    let iterations = 0
    return {
      strategy: 'unidirectional',
      committedRevision: this.committedRevision,
      skipFailsafe: this.skipFailsafe,
      ...this.staticContinuation,
      ...Object.fromEntries(
        await Parallel.map(
          membersToPersist,
          async(key) => {
            const value = this[key]
            if (
              value &&
              value.CREATE &&
              value.REMOVE &&
              value.UPDATE &&
              value.MOVE &&
              value.REORDER
            ) {
              // property holds a Plan
              return [
                key,
                Object.fromEntries(
                  await Parallel.map(
                    Object.entries(value),
                    async([key, diff]: [
                      string,
                      Diff<
                        TItemLocation,
                        TItemLocation,
                        Action<TItemLocation, TItemLocation>
                      >
                    ]) => {
                      if (diff && diff.toJSONAsync) {
                        return [key, await diff.toJSONAsync()]
                      }
                      if (diff && diff.toJSON) {
                        if (++iterations % 1000 === 0) {
                          await yieldToEventLoop()
                        }
                        return [key, diff.toJSON()]
                      }
                      return [key, diff]
                    }
                  )
                ),
              ]
            }
            if (value && value.toJSONAsync) {
              return [key, await value.toJSONAsync()]
            }
            if (value && value.toJSON) {
              if (++iterations % 1000 === 0) {
                await yieldToEventLoop()
              }
              return [key, value.toJSON()]
            }
            return [key, value]
          },
          1
        )
      ),
    }
  }
}
