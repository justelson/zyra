import assert from 'node:assert/strict'
import { Schema } from '@milkdown/kit/prose/model'
import { createDocumentSource, markdownRanges } from '../src/renderer/src/components/ui/file-preview/markdownDocumentSource'

const schema = new Schema({ nodes: {doc:{content:'paragraph+'},paragraph:{content:'text*'},text:{}} })
const paragraph = (text:string) => schema.node('paragraph',null,text ? schema.text(text) : null)
const heading=paragraph('Heading'), body=paragraph('One'), list=paragraph('Task')
const initial=schema.node('doc',null,[heading,body,list])
const source='\uFEFFHeading\r\n=======\r\n\r\nOne\r\n\r\n\r\n* [ ] Task\r\n'
const write=createDocumentSource(source,initial,doc=>doc.textContent+'\n')
assert.equal(write(initial),source)
assert.equal(write(schema.node('doc',null,[heading,paragraph('Two'),list])),source.replace('One','Two'))
assert.equal(write(schema.node('doc',null,[paragraph('Heading'),paragraph('One'),paragraph('Task')])),source)
assert.equal(write(schema.node('doc',null,[paragraph('Replacement'),list])),'\uFEFFReplacement\r\n\r\n* [ ] Task\r\n')
const empty=schema.node('doc',null,[paragraph('')])
assert.equal(createDocumentSource('',empty,doc=>doc.textContent+'\n')(schema.node('doc',null,[body])),'One')
const code='```ts\nconsole.log(1)\n```'
assert.deepEqual(markdownRanges(code),[{start:0,end:code.length}])
console.log('Markdown source: untouched blocks, heading spelling, tasks, CRLF, BOM, empty files, cross-block edits and undo passed')
