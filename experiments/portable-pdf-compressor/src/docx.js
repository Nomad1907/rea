/*
 * En küçük DOCX (Office Open XML) yazıcısı. Model:
 *   doc = { font, size, sections: [{ width, height, margins: {top,right,bottom,left}, blocks }] }  (ölçüler pt)
 *   blocks: paragraf { type: 'p', runs, align, indLeft, indFirst, before, after, line, lineRule, tabs }
 *           tablo    { type: 'table', widths, indent, borders, rows: [{ height, cells: [{ span, vmerge, blocks, valign }] }] }
 *           görüntü  { type: 'image', bytes, mime, width, height, indLeft, align }
 *   runs: { text, bold, italic, size, font, color, highlight: 'guess'|'unreadable', comment, tab, br }
 */
(function (global) {
  'use strict';

  const esc = (s) => String(s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const tw = (pt) => Math.round(pt * 20);
  const emu = (pt) => Math.round(pt * 12700);
  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
    + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
    + 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" '
    + 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" '
    + 'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

  const MARKS = {
    guess: '<w:highlight w:val="yellow"/>',
    unreadable: '<w:shd w:val="clear" w:color="auto" w:fill="FF9B9B"/>',
  };

  function createWriter(doc) {
    const media = [];
    const comments = [];
    let drawingId = 1;

    function runProps(r) {
      let p = '';
      if (r.font && r.font !== doc.font) p += `<w:rFonts w:ascii="${esc(r.font)}" w:hAnsi="${esc(r.font)}" w:cs="${esc(r.font)}"/>`;
      if (r.bold) p += '<w:b/><w:bCs/>';
      if (r.italic) p += '<w:i/><w:iCs/>';
      if (r.color && !/^0{6}$/i.test(r.color)) p += `<w:color w:val="${r.color}"/>`;
      if (r.size && Math.abs(r.size - doc.size) > 0.01) {
        const hp = Math.max(2, Math.round(r.size * 2));
        p += `<w:sz w:val="${hp}"/><w:szCs w:val="${hp}"/>`;
      }
      if (r.highlight) p += MARKS[r.highlight] || '';
      return p ? `<w:rPr>${p}</w:rPr>` : '';
    }

    function run(r) {
      const props = runProps(r);
      let body;
      if (r.tab) body = '<w:tab/>';
      else if (r.br) body = '<w:br/>';
      else body = `<w:t xml:space="preserve">${esc(r.text)}</w:t>`;
      let xml = `<w:r>${props}${body}</w:r>`;
      if (r.comment) {
        const id = comments.length;
        comments.push(r.comment);
        xml = `<w:commentRangeStart w:id="${id}"/>${xml}<w:commentRangeEnd w:id="${id}"/>`
          + `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${id}"/></w:r>`;
      }
      return xml;
    }

    function paraProps(b, extra = '') {
      let p = '';
      if (b.keepNext) p += '<w:keepNext/>';
      if (b.tabs && b.tabs.length) {
        p += `<w:tabs>${b.tabs.map((t) => `<w:tab w:val="${t.type || 'left'}" w:pos="${tw(t.pos)}"/>`).join('')}</w:tabs>`;
      }
      const sp = [];
      if (b.before) sp.push(`w:before="${tw(b.before)}"`);
      sp.push(`w:after="${tw(b.after || 0)}"`);
      if (b.line) sp.push(`w:line="${b.lineRule === 'auto' ? Math.round(b.line * 240) : tw(b.line)}" w:lineRule="${b.lineRule || 'auto'}"`);
      p += `<w:spacing ${sp.join(' ')}/>`;
      const ind = [];
      if (b.indLeft) ind.push(`w:left="${tw(b.indLeft)}"`);
      if (b.indRight) ind.push(`w:right="${tw(b.indRight)}"`);
      if (b.indFirst > 0) ind.push(`w:firstLine="${tw(b.indFirst)}"`);
      if (b.indFirst < 0) ind.push(`w:hanging="${tw(-b.indFirst)}"`);
      if (ind.length) p += `<w:ind ${ind.join(' ')}/>`;
      if (b.align && b.align !== 'left') p += `<w:jc w:val="${b.align === 'justify' ? 'both' : b.align}"/>`;
      return `<w:pPr>${p}${extra}</w:pPr>`;
    }

    function paragraph(b, extra) {
      return `<w:p>${paraProps(b, extra)}${(b.runs || []).map(run).join('')}</w:p>`;
    }

    function image(b, extra) {
      const index = media.length + 1;
      const ext = b.mime === 'image/png' ? 'png' : 'jpeg';
      media.push({ name: `image${index}.${ext}`, bytes: b.bytes, rid: `rIdImg${index}` });
      const id = drawingId++;
      const cx = emu(b.width);
      const cy = emu(b.height);
      const graphic = `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">`
        + `<pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Resim ${id}"/><pic:cNvPicPr/></pic:nvPicPr>`
        + `<pic:blipFill><a:blip r:embed="rIdImg${index}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
        + `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>`
        + `</pic:pic></a:graphicData></a:graphic>`;
      const drawing = `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>`
        + `<wp:docPr id="${id}" name="Resim ${id}"/><wp:cNvGraphicFramePr/>${graphic}</wp:inline></w:drawing>`;
      return `<w:p>${paraProps({ ...b, line: 0 }, extra)}<w:r>${drawing}</w:r></w:p>`;
    }

    function table(b) {
      const borders = b.borders
        ? '<w:tblBorders>' + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
          .map((s) => `<w:${s} w:val="single" w:sz="4" w:space="0" w:color="000000"/>`).join('') + '</w:tblBorders>'
        : '<w:tblBorders>' + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="nil"/>`).join('') + '</w:tblBorders>';
      const total = b.widths.reduce((a, w) => a + w, 0);
      const margin = b.borders ? 57 : 0; // hücre iç boşluğu (twip)
      let xml = `<w:tbl><w:tblPr><w:tblW w:w="${tw(total)}" w:type="dxa"/>`
        + (b.indent ? `<w:tblInd w:w="${tw(b.indent)}" w:type="dxa"/>` : '')
        + `${borders}<w:tblLayout w:type="fixed"/>`
        + `<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="${margin}" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="${margin}" w:type="dxa"/></w:tblCellMar>`
        + `<w:tblLook w:val="0000"/></w:tblPr><w:tblGrid>${b.widths.map((w) => `<w:gridCol w:w="${tw(w)}"/>`).join('')}</w:tblGrid>`;
      for (const row of b.rows) {
        xml += '<w:tr><w:trPr><w:cantSplit/>' + (row.height ? `<w:trHeight w:val="${tw(row.height)}" w:hRule="atLeast"/>` : '') + '</w:trPr>';
        let col = 0;
        for (const cell of row.cells) {
          const span = cell.span || 1;
          const width = b.widths.slice(col, col + span).reduce((a, w) => a + w, 0);
          col += span;
          let tcPr = `<w:tcW w:w="${tw(width)}" w:type="dxa"/>`;
          if (span > 1) tcPr += `<w:gridSpan w:val="${span}"/>`;
          if (cell.vmerge) tcPr += cell.vmerge === 'restart' ? '<w:vMerge w:val="restart"/>' : '<w:vMerge/>';
          if (cell.valign) tcPr += `<w:vAlign w:val="${cell.valign}"/>`;
          const inner = cell.vmerge === 'continue' || !cell.blocks || !cell.blocks.length
            ? '<w:p><w:pPr><w:spacing w:after="0"/></w:pPr></w:p>'
            : blocks(cell.blocks, true);
          xml += `<w:tc><w:tcPr>${tcPr}</w:tcPr>${inner}</w:tc>`;
        }
        xml += '</w:tr>';
      }
      return `${xml}</w:tbl>`;
    }

    // Hücre içleri paragrafla bitmelidir; tablodan sonra boş paragraf eklenir.
    function blocks(list, inCell) {
      let xml = '';
      list.forEach((b, i) => {
        // Word'de tablonun "önce boşluğu" yoktur: boşluk tam yükseklikli bir ara paragrafla verilir.
        // Ardışık iki tablo arasındaki paragraf, Word'ün onları tek tabloda birleştirmesini de önler.
        if (b.type === 'table' && (b.before >= 1 || (i > 0 && list[i - 1].type === 'table'))) {
          xml += `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${Math.max(20, tw(b.before || 1))}" w:lineRule="exact"/><w:rPr><w:sz w:val="2"/></w:rPr></w:pPr></w:p>`;
        }
        if (b.type === 'table') xml += table(b);
        else if (b.type === 'image') xml += image(b);
        else xml += paragraph(b);
      });
      if (inCell && (!list.length || list[list.length - 1].type === 'table')) xml += '<w:p><w:pPr><w:spacing w:after="0"/></w:pPr></w:p>';
      return xml;
    }

    function sectPr(s) {
      const m = s.margins;
      const orient = s.width > s.height ? ' w:orient="landscape"' : '';
      return `<w:sectPr><w:pgSz w:w="${tw(s.width)}" w:h="${tw(s.height)}"${orient}/>`
        + `<w:pgMar w:top="${tw(m.top)}" w:right="${tw(m.right)}" w:bottom="${tw(m.bottom)}" w:left="${tw(m.left)}" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>`;
    }

    function document() {
      let body = '';
      doc.sections.forEach((s, i) => {
        const last = i === doc.sections.length - 1;
        let content = blocks(s.blocks);
        if (!last) {
          // Bölüm (sayfa) sonu, bölümün son paragrafının pPr'ına yazılır.
          content += `<w:p><w:pPr><w:spacing w:after="0" w:line="20" w:lineRule="exact"/>${sectPr(s)}</w:pPr></w:p>`;
        } else {
          content += sectPr(s);
        }
        body += content;
      });
      return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}</w:body></w:document>`;
    }

    return { document, media, comments };
  }

  function styles(doc) {
    const hp = Math.round(doc.size * 2);
    const f = esc(doc.font);
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${f}" w:hAnsi="${f}" w:cs="${f}" w:eastAsia="${f}"/><w:sz w:val="${hp}"/><w:szCs w:val="${hp}"/><w:lang w:val="tr-TR"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style>
<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:semiHidden/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
<w:style w:type="character" w:styleId="CommentReference"><w:name w:val="annotation reference"/><w:semiHidden/><w:rPr><w:sz w:val="16"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="CommentText"><w:name w:val="annotation text"/><w:semiHidden/><w:rPr><w:sz w:val="20"/></w:rPr></w:style>
</w:styles>`;
  }

  function commentsXml(list) {
    const date = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments ${NS}>`
      + list.map((c, i) => `<w:comment w:id="${i}" w:author="OCR" w:initials="OCR" w:date="${date}">`
        + `<w:p><w:pPr><w:pStyle w:val="CommentText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>`
        + `<w:r><w:t xml:space="preserve">${esc(c)}</w:t></w:r></w:p></w:comment>`).join('')
      + '</w:comments>';
  }

  // doc → .docx baytları
  function build(doc) {
    const w = createWriter(doc);
    const documentXml = w.document();
    const enc = new TextEncoder();
    const hasComments = w.comments.length > 0;
    const rels = [
      '<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
      ...w.media.map((m) => `<Relationship Id="${m.rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`),
    ];
    if (hasComments) rels.push('<Relationship Id="rIdComments" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/>');
    const files = [
      { name: '[Content_Types].xml', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>'
        + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
        + (hasComments ? '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' : '')
        + '</Types>' },
      { name: '_rels/.rels', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        + '</Relationships>' },
      { name: 'word/_rels/document.xml.rels', text: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>` },
      { name: 'word/document.xml', text: documentXml },
      { name: 'word/styles.xml', text: styles(doc) },
    ];
    if (hasComments) files.push({ name: 'word/comments.xml', text: commentsXml(w.comments) });
    const entries = files.map((f) => ({ name: f.name, bytes: enc.encode(f.text), compress: true }));
    for (const m of w.media) entries.push({ name: `word/media/${m.name}`, bytes: m.bytes, compress: false });
    return global.PdfZip.createZip(entries);
  }

  global.PdfDocx = { build };
})(typeof window !== 'undefined' ? window : globalThis);
