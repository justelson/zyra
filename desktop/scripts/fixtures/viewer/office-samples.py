"""Build synthetic local Office packages with a distinct foreground text color."""
import sys
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(sys.argv[1])
office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
main = 'http://schemas.openxmlformats.org/'

def package(extension, name, parts):
    types = []
    with ZipFile(root / ('sample.' + extension), 'w', ZIP_DEFLATED) as z:
        for path, (kind, body, relations) in parts.items():
            types.append(f'<Override PartName="/{path}" ContentType="application/vnd.openxmlformats-officedocument.{kind}+xml"/>')
            z.writestr(path, body)
            if relations:
                folder, filename = path.rsplit('/', 1)
                z.writestr(f'{folder}/_rels/{filename}.rels', rels(relations))
        z.writestr('_rels/.rels', rels([('officeDocument', name)]))
        z.writestr('[Content_Types].xml', f'<Types xmlns="{main}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>{"".join(types)}</Types>')

def rels(entries):
    body = ''.join(f'<Relationship Id="rId{i}" Type="{office}/{kind}" Target="{path}"/>' for i, (kind, path) in enumerate(entries, 1))
    return f'<Relationships xmlns="{main}package/2006/relationships">{body}</Relationships>'

paragraphs = ''.join(f'<w:p><w:r><w:rPr><w:color w:val="DD1389"/><w:sz w:val="30"/></w:rPr><w:t>Quarterly forecast {i}</w:t></w:r></w:p>' for i in range(1, 301))
package('docx', 'word/document.xml', {'word/document.xml': ('wordprocessingml.document.main', f'<w:document xmlns:w="{main}wordprocessingml/2006/main"><w:body>{paragraphs}<w:sectPr/></w:body></w:document>', [])})

sheet = main + 'spreadsheetml/2006/main'
rows = ''.join(f'<row r="{i}"><c r="A{i}" t="inlineStr"><is><t>Forecast</t></is></c><c r="B{i}"><v>{i}</v></c></row>' for i in range(1, 1001))
package('xlsx', 'xl/workbook.xml', {
    'xl/workbook.xml': ('spreadsheetml.sheet.main', f'<workbook xmlns="{sheet}" xmlns:r="{office}"><sheets><sheet name="Quarter" sheetId="1" r:id="rId1"/></sheets></workbook>', [('worksheet','worksheets/sheet1.xml'), ('styles','styles.xml')]),
    'xl/worksheets/sheet1.xml': ('spreadsheetml.worksheet', f'<worksheet xmlns="{sheet}"><dimension ref="A1:B1000"/><sheetData>{rows}</sheetData></worksheet>', []),
    'xl/styles.xml': ('spreadsheetml.styles', f'<styleSheet xmlns="{sheet}"><fonts count="1"><font><sz val="12"/><color rgb="FFDD1389"/><name val="Arial"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellXfs count="1"><xf fontId="0" fillId="0" borderId="0" numFmtId="0" applyFont="1"/></cellXfs></styleSheet>', [])})

ns = f'xmlns:p="{main}presentationml/2006/main" xmlns:a="{main}drawingml/2006/main" xmlns:r="{office}"'
slides = range(1, 21)
ids = ''.join(f'<p:sldId id="{255+i}" r:id="rId{i}"/>' for i in slides)
parts = {'ppt/presentation.xml': ('presentationml.presentation.main', f'<p:presentation {ns}><p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>', [('slide',f'slides/slide{i}.xml') for i in slides])}
for i in slides:
    parts[f'ppt/slides/slide{i}.xml'] = ('presentationml.slide', f'''<p:sld {ns}><p:cSld><p:spTree>
    <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>
    <p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>
    <p:spPr><a:xfrm><a:off x="400000" y="500000"/><a:ext cx="8000000" cy="1500000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
    <p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="3400"><a:solidFill><a:srgbClr val="DD1389"/></a:solidFill></a:rPr><a:t>Quarterly forecast {i}</a:t></a:r></a:p></p:txBody></p:sp>
    </p:spTree></p:cSld></p:sld>''', [])
package('pptx', 'ppt/presentation.xml', parts)
