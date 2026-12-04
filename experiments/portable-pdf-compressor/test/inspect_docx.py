"""Prints a JSON summary of a DOCX for the PDF→Word tests: paragraphs (with OCR marks),
tables (cells, spans, vertical merges, borders), images, comments and sections.
Usage: python3 -I inspect_docx.py FILE.docx"""
import json, sys, zipfile
from docx import Document
from docx.oxml.ns import qn

path = sys.argv[1]
doc = Document(path)
W = lambda t: qn('w:' + t)

def para_info(p):
    text, marks = '', []
    for r in p.iter(W('r')):
        t = ''
        for x in r.iterchildren():
            if x.tag == W('t'): t += x.text or ''
            elif x.tag == W('tab'): t += '\t'
            elif x.tag == W('br'): t += '\n'
        rpr = r.find(W('rPr'))
        if rpr is not None and t.strip():
            if rpr.find(W('highlight')) is not None: marks.append(['guess', t.strip()])
            elif rpr.find(W('shd')) is not None: marks.append(['unreadable', t.strip()])
        text += t
    ppr = p.find(W('pPr'))
    ind = ppr.find(W('ind')) if ppr is not None else None
    jc = ppr.find(W('jc')) if ppr is not None else None
    return {'text': text, 'marks': marks,
            'align': jc.get(W('val')) if jc is not None else 'left',
            'hanging': ind is not None and ind.get(W('hanging')) is not None}

def walk(el):
    out = []
    for ch in el.iterchildren():
        if ch.tag == W('p'):
            info = para_info(ch)
            if info['text'].strip(): out.append({'type': 'p', **info})
        elif ch.tag == W('tbl'):
            borders = ch.find('.//' + W('tblBorders'))
            rows = []
            for tr in ch.findall(W('tr')):
                cells = []
                for tc in tr.findall(W('tc')):
                    span = tc.find('.//' + W('gridSpan'))
                    vm = tc.find('.//' + W('vMerge'))
                    cells.append({'span': int(span.get(W('val'))) if span is not None else 1,
                                  'vmerge': (vm.get(W('val')) or 'continue') if vm is not None else None,
                                  'blocks': walk(tc)})
                rows.append(cells)
            bordered = borders is not None and any(b.get(W('val')) not in (None, 'nil', 'none') for b in borders)
            out.append({'type': 'table', 'bordered': bordered, 'rows': rows})
    return out

z = zipfile.ZipFile(path)
names = z.namelist()
comments = z.read('word/comments.xml').decode().count('<w:comment ') if 'word/comments.xml' in names else 0
body = doc.element.body
print(json.dumps({
    'blocks': walk(body),
    'images': len([n for n in names if n.startswith('word/media/')]),
    'comments': comments,
    'sections': len(doc.sections),
    'pageSizes': [[round(s.page_width.pt), round(s.page_height.pt)] for s in doc.sections],
}, ensure_ascii=False))
