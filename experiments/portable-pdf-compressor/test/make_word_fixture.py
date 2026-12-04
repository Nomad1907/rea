"""Creates the PDF→Word test sources.
  report : Turkish DOCX with headings, justified text, a bulleted list, a bordered table with
           merged cells, a tab-aligned signature line and a chart image.
  columns: a title followed by two-column newspaper-style text.
Usage: python3 make_word_fixture.py OUT.docx [report|columns]"""
import sys
from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Pt, Cm, RGBColor
from PIL import Image, ImageDraw
import io

from docx.enum.section import WD_SECTION
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

kind = sys.argv[2] if len(sys.argv) > 2 else 'report'
doc = Document()
sec = doc.sections[0]
sec.page_width, sec.page_height = Cm(21), Cm(29.7)
for side in ('left_margin', 'right_margin', 'top_margin', 'bottom_margin'):
    setattr(sec, side, Cm(2.5))
style = doc.styles['Normal']
style.font.name = 'Liberation Serif'
style.font.size = Pt(11)

if kind == 'columns':
    h = doc.add_paragraph()
    h.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = h.add_run('BÜLTEN')
    r.bold = True
    r.font.size = Pt(20)
    new = doc.add_section(WD_SECTION.CONTINUOUS)
    cols = OxmlElement('w:cols')
    cols.set(qn('w:num'), '2')
    cols.set(qn('w:space'), '720')
    new._sectPr.append(cols)
    left = ('Sol sütun metni başlıyor. Kooperatif üyeleri bahar dönemi toplantısında yeni '
            'sulama projesini görüştü. Projenin ilk aşaması nisan ayında tamamlanacak. ') * 3
    right = ('Sağ sütun metni burada. Bölgedeki öğrenciler için açılan kütüphane yoğun ilgi '
             'gördü. Gönüllüler hafta sonları okuma etkinlikleri düzenliyor. ') * 3
    p = doc.add_paragraph(left.strip())
    p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    p.add_run().add_break(__import__('docx.enum.text', fromlist=['WD_BREAK']).WD_BREAK.COLUMN)
    p2 = doc.add_paragraph(right.strip())
    p2.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    doc.save(sys.argv[1])
    sys.exit(0)

h = doc.add_paragraph()
h.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = h.add_run('YILLIK FAALİYET RAPORU')
r.bold = True
r.font.size = Pt(18)

p = doc.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
p.add_run('Şirket Genel Müdürlüğü — 2026').italic = True

body = ('Bu rapor, şirketimizin geçtiğimiz yıl boyunca yürüttüğü çalışmaları özetlemektedir. '
        'Üretim kapasitesi artırılmış, müşteri memnuniyeti ölçümlerinde belirgin bir iyileşme '
        'sağlanmıştır. Çalışanlarımızın özverili gayretleri sayesinde hedeflerimizin büyük '
        'çoğunluğuna ulaşılmış ve yeni pazarlara açılma konusunda önemli adımlar atılmıştır.')
p = doc.add_paragraph(body)
p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
p.paragraph_format.first_line_indent = Cm(1)

hd = doc.add_paragraph()
r = hd.add_run('1. Finansal Göstergeler')
r.bold = True
r.font.size = Pt(14)
r.font.color.rgb = RGBColor(0x1F, 0x4E, 0x99)

t = doc.add_table(rows=5, cols=4)
t.style = 'Table Grid'
t.alignment = WD_TABLE_ALIGNMENT.CENTER
rows = [
    ['Kalem', '2025', '2026', 'Değişim'],
    ['Satış Gelirleri', '12.450.000', '15.780.000', '%26,7'],
    ['Faaliyet Giderleri', '8.120.000', '9.040.000', '%11,3'],
    ['Net Kâr', '3.210.000', '5.115.000', '%59,3'],
    ['Toplam', '', '', ''],
]
for i, row in enumerate(rows):
    for j, v in enumerate(row):
        t.cell(i, j).text = v
for j in range(4):
    for par in t.cell(0, j).paragraphs:
        for run in par.runs:
            run.bold = True
merged = t.cell(4, 1).merge(t.cell(4, 3))
merged.text = 'Bütçe hedefinin üzerinde gerçekleşti'

doc.add_paragraph()
hd = doc.add_paragraph()
r = hd.add_run('2. Öne Çıkan Gelişmeler')
r.bold = True
r.font.size = Pt(14)
for item in ['Yeni üretim tesisi Gaziantep\'te faaliyete geçti.',
             'İhracat payı toplam satışların %38\'ine yükseldi.',
             'Çalışan sayısı 412 kişiye ulaştı.']:
    doc.add_paragraph(item, style='List Bullet')

img = Image.new('RGB', (600, 260), 'white')
d = ImageDraw.Draw(img)
vals = [60, 120, 90, 180, 220]
cols = [(31, 78, 153), (220, 80, 60), (60, 160, 90), (240, 170, 30), (120, 60, 160)]
for k, v in enumerate(vals):
    d.rectangle([40 + k * 110, 240 - v, 120 + k * 110, 240], fill=cols[k])
d.line([20, 240, 590, 240], fill='black', width=3)
buf = io.BytesIO()
img.save(buf, 'PNG')
buf.seek(0)
pic = doc.add_paragraph()
pic.alignment = WD_ALIGN_PARAGRAPH.CENTER
pic.add_run().add_picture(buf, width=Cm(10))

p = doc.add_paragraph()
p.paragraph_format.tab_stops.add_tab_stop(Cm(10))
p.add_run('Hazırlayan: Ayşe Yılmaz\tOnaylayan: Mehmet Öztürk')

doc.save(sys.argv[1])
