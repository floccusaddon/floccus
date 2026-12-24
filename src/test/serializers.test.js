import { expect } from './utils'
import Html from '../lib/serializers/Html'
import XbelSerializer from '../lib/serializers/Xbel'
import { Bookmark, Folder, ItemLocation } from '../lib/Tree'
import { XbelParseError } from '../errors/Error'

const html = (body) => `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
${body}
</DL><p>`

const xbel = (body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xbel PUBLIC "+//IDN python.org//DTD XML Bookmark Exchange Language 1.0//EN//XML" "http://pyxml.sourceforge.net/topics/dtds/xbel.dtd">
<xbel version="1.0">
${body}
</xbel>`

// Flattens a tree to "title|url" -> id, which is what has to stay put
function idsByContent(folder, prefix = '') {
  const ids = {}
  for (const child of folder.children) {
    const key = prefix + '/' + child.title + (child.type === 'bookmark' ? '|' + child.url : '')
    expect(ids[key]).to.equal(undefined)
    ids[key] = String(child.id)
    expect(String(child.parentId)).to.equal(String(folder.id))
    if (child.type === 'folder') {
      Object.assign(ids, idsByContent(child, key))
    }
  }
  return ids
}

function allIds(folder) {
  return folder.children.flatMap(child =>
    [String(child.id), ...(child.type === 'folder' ? allIds(child) : [])]
  )
}

const formats = {
  html: {
    serializer: Html,
    bookmark: (title, url, id) => `<DT><A HREF="${url}"${id ? ` ID="${id}"` : ''}>${title}</A>`,
    folder: (title, children, id) => `<DT><H3${id ? ` ID="${id}"` : ''}>${title}</H3>\n<DL><p>\n${children.join('\n')}\n</DL><p>`,
    wrap: html,
    // serialize() already emits the outer <DL>, like WebDav's createHTML expects
    document: (serialized) => `<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<TITLE>Bookmarks</TITLE>\n${serialized}`,
  },
  xbel: {
    serializer: XbelSerializer,
    bookmark: (title, url, id) => `<bookmark href="${url}"${id ? ` id="${id}"` : ''}><title>${title}</title></bookmark>`,
    folder: (title, children, id) => `<folder${id ? ` id="${id}"` : ''}><title>${title}</title>\n${children.join('\n')}\n</folder>`,
    wrap: xbel,
    document: xbel,
  },
}

describe('Bookmark file serializers', function() {
  Object.entries(formats).forEach(([name, { serializer, bookmark, folder, wrap, document }]) => {
    describe(name + ': files without ids', function() {
      const parse = (items) => serializer.deserialize(wrap(items.join('\n')))

      it('gives every item a distinct negative id', function() {
        const tree = parse([
          bookmark('A', 'https://a.example/'),
          folder('F', [bookmark('B', 'https://b.example/'), folder('G', [])]),
        ])
        const ids = allIds(tree)
        expect(ids).to.have.lengthOf(4)
        expect(new Set(ids).size).to.equal(4)
        ids.forEach(id => {
          expect(Number(id)).to.be.below(0)
          expect(Number.isSafeInteger(Number(id))).to.equal(true)
        })
        idsByContent(tree) // checks parentIds
      })

      it('keeps ids when items are inserted, removed or reordered elsewhere', function() {
        const before = idsByContent(parse([
          bookmark('A', 'https://a.example/'),
          folder('F', [bookmark('B', 'https://b.example/'), folder('G', [bookmark('C', 'https://c.example/')])]),
          bookmark('D', 'https://d.example/'),
        ]))
        const after = idsByContent(parse([
          bookmark('New', 'https://new.example/'),
          bookmark('D', 'https://d.example/'),
          folder('F', [folder('G', [bookmark('C', 'https://c.example/')]), bookmark('Other', 'https://other.example/'), bookmark('B', 'https://b.example/')]),
        ]))
        for (const key of ['/D|https://d.example/', '/F', '/F/B|https://b.example/', '/F/G', '/F/G/C|https://c.example/']) {
          expect(after[key]).to.equal(before[key])
        }
      })

      it('keeps a bookmark\'s id when it moves to another folder', function() {
        const before = idsByContent(parse([
          folder('F', [bookmark('B', 'https://b.example/')]),
          folder('G', []),
        ]))
        const after = idsByContent(parse([
          folder('F', []),
          folder('G', [bookmark('B', 'https://b.example/')]),
        ]))
        expect(after['/G/B|https://b.example/']).to.equal(before['/F/B|https://b.example/'])
      })

      it('gives a renamed folder a new id', function() {
        const before = idsByContent(parse([folder('F', [])]))
        const after = idsByContent(parse([folder('Renamed', [])]))
        expect(after['/Renamed']).to.not.equal(before['/F'])
      })

      it('tells duplicates apart', function() {
        const tree = parse([
          bookmark('A', 'https://a.example/'),
          bookmark('A again', 'https://a.example/'),
          folder('F', [bookmark('A in F', 'https://a.example/')]),
          folder('F', []),
        ])
        expect(new Set(allIds(tree)).size).to.equal(5)
      })

      it('never reuses an id the file already contains', function() {
        const derived = String(parse([bookmark('A', 'https://a.example/')]).children[0].id)
        const tree = parse([
          bookmark('Has the id already', 'https://other.example/', derived),
          bookmark('A', 'https://a.example/'),
        ])
        expect(String(tree.children[0].id)).to.equal(derived)
        expect(String(tree.children[1].id)).to.not.equal(derived)
      })

      it('leaves explicit ids alone and reads its own ids back unchanged', function() {
        const tree = parse([
          bookmark('A', 'https://a.example/', '5'),
          folder('F', [bookmark('B', 'https://b.example/')], '7'),
        ])
        expect(String(tree.children[0].id)).to.equal('5')
        expect(String(tree.children[1].id)).to.equal('7')
        const ids = idsByContent(tree)

        const roundTripped = serializer.deserialize(document(serializer.serialize(tree)))
        expect(idsByContent(roundTripped)).to.deep.equal(ids)
      })

      it('asks for the file to be written only if some items had ids and others didn\'t', function() {
        const persistIds = (items) => serializer.deserializeFile(wrap(items.join('\n'))).persistIds
        // another program's file: it would strip the ids again anyway
        expect(persistIds([
          bookmark('A', 'https://a.example/'),
          folder('F', [bookmark('B', 'https://b.example/')]),
        ])).to.equal(false)
        // floccus' own file: nothing to store
        expect(persistIds([
          bookmark('A', 'https://a.example/', '1'),
          folder('F', [bookmark('B', 'https://b.example/', '3')], '2'),
        ])).to.equal(false)
        // floccus' file with items added by a program that keeps ids
        expect(persistIds([
          bookmark('A', 'https://a.example/', '1'),
          folder('F', [bookmark('New', 'https://new.example/')], '2'),
        ])).to.equal(true)
        // deserialize() is the same tree
        const items = [bookmark('A', 'https://a.example/', '1'), bookmark('New', 'https://new.example/')]
        expect(idsByContent(serializer.deserialize(wrap(items.join('\n')))))
          .to.deep.equal(idsByContent(serializer.deserializeFile(wrap(items.join('\n'))).tree))
      })

      it('needs no further write once the derived ids are stored', function() {
        const tree = serializer.deserializeFile(wrap([
          bookmark('A', 'https://a.example/', '1'),
          folder('F', [bookmark('New', 'https://new.example/')], '2'),
        ].join('\n'))).tree
        const reread = serializer.deserializeFile(document(serializer.serialize(tree)))
        expect(reread.persistIds).to.equal(false)
        expect(idsByContent(reread.tree)).to.deep.equal(idsByContent(tree))
      })

      it('derives the same ids again after another program strips them', function() {
        const items = [
          bookmark('A', 'https://a.example/'),
          folder('F', [bookmark('B', 'https://b.example/'), folder('G', [])]),
        ]
        const first = parse(items)
        // floccus wrote the file with the derived ids...
        const written = idsByContent(serializer.deserialize(document(serializer.serialize(first))))
        // ...and another program rewrote it without any
        expect(idsByContent(parse(items))).to.deep.equal(written)
      })
    })
  })

  describe('tags', function() {
    const tree = (...bookmarks) => new Folder({
      id: 0,
      title: 'root',
      location: ItemLocation.SERVER,
      children: bookmarks.map((bm, i) => new Bookmark({id: i + 1, parentId: 0, location: ItemLocation.SERVER, ...bm})),
    })

    Object.entries(formats).forEach(([name, { serializer, document }]) => {
      it(name + ': round-trips tags', function() {
        const parsed = serializer.deserialize(document(serializer.serialize(tree(
          {title: 'A', url: 'https://a.example/', tags: ['recipes', 'read later', 'a&b <c> "d\'']},
          {title: 'B', url: 'https://b.example/', tags: []},
          {title: 'C', url: 'https://c.example/'},
        ))))
        expect(parsed.children[0].tags).to.deep.equal(['a&b <c> "d\'', 'read later', 'recipes'])
        // a file has nothing to hide: no tags in the file means no tags, not "unknown"
        expect(parsed.children[1].tags).to.deep.equal([])
        expect(parsed.children[2].tags).to.deep.equal([])
      })

      it(name + ': reads a bookmark without tags as having none', function() {
        const parsed = serializer.deserialize(formats[name].wrap(formats[name].bookmark('A', 'https://a.example/', '1')))
        expect(parsed.children[0].tags).to.deep.equal([])
      })
    })

    it('html: reads the TAGS attribute of other programs\' exports', function() {
      const parsed = Html.deserialize(html('<DT><A HREF="https://a.example/" ADD_DATE="1" TAGS="foo,bar baz, qux">A</A>'))
      expect(parsed.children[0].tags).to.deep.equal(['bar baz', 'foo', 'qux'])
    })

    it('xbel: keeps tags in floccus\' own metadata and leaves untagged bookmarks as before', function() {
      const serialized = XbelSerializer.serialize(tree(
        {title: 'A', url: 'https://a.example/', tags: ['x']},
        {title: 'B', url: 'https://b.example/', tags: []},
      ))
      expect(serialized).to.contain('<metadata owner="https://floccus.org">')
      expect(serialized.match(/<info>/g)).to.have.lengthOf(1)
    })

    it('xbel: ignores other owners\' metadata', function() {
      const parsed = XbelSerializer.deserialize(xbel(`<bookmark href="https://a.example/" id="1"><title>A</title>
        <info>
          <metadata owner="http://freedesktop.org"><tag>not ours</tag></metadata>
          <metadata owner="https://floccus.org"><tag>ours</tag></metadata>
        </info>
      </bookmark>`))
      expect(parsed.children[0].tags).to.deep.equal(['ours'])
    })
  })

  describe('xbel: entities', function() {
    it('reads a large file full of predefined entities', function() {
      const count = 50000
      const items = []
      for (let i = 0; i < count; i++) {
        items.push(`<bookmark href="https://a.example/?a=${i}&amp;b=1&amp;c=2" id="${i + 1}"><title>A &amp; B &lt;${i}&gt; &quot;&apos;</title></bookmark>`)
      }
      const parsed = XbelSerializer.deserialize(xbel(items.join('\n')))
      expect(parsed.children).to.have.lengthOf(count)
      expect(parsed.children[count - 1].url).to.equal(`https://a.example/?a=${count - 1}&b=1&c=2`)
      expect(parsed.children[count - 1].title).to.equal(`A & B <${count - 1}> "'`)
    })

    const withDoctype = (declarations, title) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xbel [
${declarations}
]>
<xbel version="1.0"><bookmark href="https://a.example/" id="1"><title>${title}</title></bookmark></xbel>`

    it('refuses a file that declares a flood of entities', function() {
      let declarations = ''
      for (let i = 0; i < 1000; i++) declarations += `<!ENTITY e${i} "x">\n`
      expect(() => XbelSerializer.deserialize(withDoctype(declarations, '&e1;'))).to.throw(XbelParseError)
    })

    it('refuses a file that expands a declared entity too often', function() {
      expect(() => XbelSerializer.deserialize(withDoctype('<!ENTITY e "x">', '&e;'.repeat(20000)))).to.throw(XbelParseError)
    })

    it('refuses a file whose declared entities expand to too much text', function() {
      expect(() => XbelSerializer.deserialize(withDoctype(`<!ENTITY e "${'lol'.repeat(3000)}">`, '&e;'.repeat(100)))).to.throw(XbelParseError)
    })

    it('still expands a few entities declared in the DOCTYPE', function() {
      const parsed = XbelSerializer.deserialize(withDoctype('<!ENTITY site "Example">', '&site; &amp; more'))
      expect(parsed.children[0].title).to.equal('Example & more')
    })

    it('reads numeric character references', function() {
      // The way buku exports its bookmarks
      const parsed = XbelSerializer.deserialize(xbel(`<folder><title>B&#252;cher</title>
        <bookmark href="https://de.wikipedia.org/wiki/K&#246;ln"><title>What&#x27;s on in K&#246;ln &#128214;</title></bookmark>
      </folder>`))
      const folder = parsed.children[0]
      expect(folder.title).to.equal('Bücher')
      expect(folder.children[0].title).to.equal('What\'s on in Köln 📖')
      expect(folder.children[0].url).to.equal('https://de.wikipedia.org/wiki/K%C3%B6ln')
    })

    it('keeps text that only looks like a reference', function() {
      const title = 'Escaping: &#39; or &amp;#39; or &copy;'
      const url = 'https://a.example/?a=1&copy;=2'
      const parsed = XbelSerializer.deserialize(xbel(XbelSerializer.serialize(new Folder({
        id: 0,
        title: 'root',
        location: ItemLocation.SERVER,
        children: [new Bookmark({ id: 1, parentId: 0, title, url, location: ItemLocation.SERVER })],
      }))))
      expect(parsed.children[0].title).to.equal(title)
      expect(parsed.children[0].url).to.equal(url)
    })
  })
})
