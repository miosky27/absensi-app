// Lembar Excel bergaya tanpa library: font/isi/garis/format angka per sel, sel digabung,
// tinggi baris, dan logo PNG di pojok kiri atas. Dipakai invoice dan kwitansi.
const { buildZipStore } = require('./xlsx-write');

function xmlEsc(v) { return String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

// Ukuran asli PNG (lebar, tinggi) dari header IHDR, untuk menjaga rasio logo.
function ukuranPng(buf) { try { return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }; } catch { return { w: 1, h: 1 }; } }

function lembarBergaya() {
  // Registri gaya: setiap kombinasi font/isi/garis/format/perataan jadi satu xf.
  const fonts = ['<font><sz val="10"/><name val="Arial"/></font>'], fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'], borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'], cacheXf = {};
  const idx = (arr, xml) => { let i = arr.indexOf(xml); if (i < 0) { arr.push(xml); i = arr.length - 1; } return i; };
  const font = (o) => idx(fonts, `<font>${o.b ? '<b/>' : ''}${o.i ? '<i/>' : ''}<sz val="${o.sz || 10}"/>${o.c ? `<color rgb="FF${o.c.replace('#', '')}"/>` : ''}<name val="Arial"/></font>`);
  const fill = (c) => (c ? idx(fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${c.replace('#', '')}"/><bgColor indexed="64"/></patternFill></fill>`) : 0);
  const border = (o) => (o ? idx(borders, `<border><left/><right/><top${o.t ? ` style="${o.t[0]}"><color rgb="FF${o.t[1].replace('#', '')}"/></top>` : '/>'}<bottom${o.btm ? ` style="${o.btm[0]}"><color rgb="FF${o.btm[1].replace('#', '')}"/></bottom>` : '/>'}<diagonal/></border>`) : 0);
  const st = (o = {}) => {
    const key = JSON.stringify(o);
    if (cacheXf[key] !== undefined) return cacheXf[key];
    const numFmt = o.fmt === 'rp' ? 164 : o.fmt === 'rp2' ? 165 : 0;
    const al = o.al || o.v || o.wrap ? `<alignment${o.al ? ` horizontal="${o.al}"` : ''}${o.v ? ` vertical="${o.v}"` : ''}${o.wrap ? ' wrapText="1"' : ''}/>` : '';
    xfs.push(`<xf numFmtId="${numFmt}" fontId="${font(o)}" fillId="${fill(o.fill)}" borderId="${border(o.bd)}" xfId="0"${numFmt ? ' applyNumberFormat="1"' : ''} applyFont="1" applyFill="1" applyBorder="1"${al ? ' applyAlignment="1">' + al + '</xf>' : '/>'}`);
    return (cacheXf[key] = xfs.length - 1);
  };
  const rows = {}; const merges = []; const tinggi = {};
  const sel = (ref, v, o) => { const m = ref.match(/^([A-Z]+)(\d+)$/); (rows[m[2]] = rows[m[2]] || []).push({ col: m[1], v, s: st(o) }); };
  const gabung = (a, b) => merges.push(`${a}:${b}`);

  // o: { nama, lebarKol: [..], kolAkhir: 'G', barisAkhir, logo, logoTinggiPx, gambar: [..], orientasi }
  function buat(o) {
    const { nama, lebarKol, kolAkhir, barisAkhir: r } = o;
    // Gambar: logo di pojok kiri atas + gambar tambahan (misalnya tanda tangan) yang ditambatkan ke sel.
    // Setiap gambar: { png, kol (0-based), baris (0-based), offX, offY (px), tinggiPx }.
    const gambar = [];
    if (o.logo) gambar.push({ png: o.logo, kol: 0, baris: 0, offX: 4, offY: 4, tinggiPx: o.logoTinggiPx || 82 });
    for (const g of o.gambar || []) if (g && g.png) gambar.push(g);
    const urutKol = (a, b) => a.col.localeCompare(b.col);
    const sheetRows = Object.keys(rows).map(Number).sort((a, b) => a - b).map((rn) => {
      const cells = rows[rn].sort(urutKol).map((c) => {
        const ref = c.col + rn;
        if (c.v === '' || c.v === null || c.v === undefined) return `<c r="${ref}" s="${c.s}"/>`;
        if (typeof c.v === 'number') return `<c r="${ref}" s="${c.s}"><v>${c.v}</v></c>`;
        return `<c r="${ref}" s="${c.s}" t="inlineStr"><is><t xml:space="preserve">${xmlEsc(c.v)}</t></is></c>`;
      }).join('');
      return `<row r="${rn}"${tinggi[rn] ? ` ht="${tinggi[rn]}" customHeight="1"` : ''}>${cells}</row>`;
    }).join('');
    const adaLogo = gambar.length > 0;
    const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
  <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>
  <cols>${lebarKol.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>
  <sheetData>${sheetRows}</sheetData>
  ${merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : ''}
  <pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>
  <pageSetup paperSize="9" orientation="${o.orientasi || 'portrait'}" fitToWidth="1" fitToHeight="0"/>
  ${adaLogo ? '<drawing r:id="rId1"/>' : ''}
  </worksheet>`;
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
  <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0;-#,##0"/><numFmt numFmtId="165" formatCode="#,##0.00"/></numFmts>
  <fonts count="${fonts.length}">${fonts.join('')}</fonts><fills count="${fills.length}">${fills.join('')}</fills><borders count="${borders.length}">${borders.join('')}</borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join('')}</cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
  </styleSheet>`;
    const files = [
      { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${adaLogo ? '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' : ''}</Types>` },
      { name: '_rels/.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
      { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${nama}" sheetId="1" r:id="rId1"/></sheets><definedNames><definedName name="_xlnm.Print_Area" localSheetId="0">${nama}!$A$1:$${kolAkhir}$${r}</definedName></definedNames></workbook>` },
      { name: 'xl/_rels/workbook.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>' },
      { name: 'xl/styles.xml', data: styles },
      { name: 'xl/worksheets/sheet1.xml', data: sheet },
    ];
    if (adaLogo) {
      const EMU = 9525;
      const anchor = gambar.map((g, i) => {
        const uk = ukuranPng(g.png), cy = Math.round(g.tinggiPx), cx = Math.round(cy * uk.w / uk.h);
        return `<xdr:oneCellAnchor><xdr:from><xdr:col>${g.kol}</xdr:col><xdr:colOff>${Math.round((g.offX || 0) * EMU)}</xdr:colOff><xdr:row>${g.baris}</xdr:row><xdr:rowOff>${Math.round((g.offY || 0) * EMU)}</xdr:rowOff></xdr:from><xdr:ext cx="${cx * EMU}" cy="${cy * EMU}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 2}" name="Gambar ${i + 1}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${i + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx * EMU}" cy="${cy * EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`;
      }).join('');
      files.push(
        { name: 'xl/worksheets/_rels/sheet1.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>' },
        { name: 'xl/drawings/_rels/drawing1.xml.rels', data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + gambar.map((g, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${i === 0 && o.logo ? 'logo' : 'gambar' + (i + 1)}.png"/>`).join('') + '</Relationships>' },
        { name: 'xl/drawings/drawing1.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchor}</xdr:wsDr>` },
        ...gambar.map((g, i) => ({ name: `xl/media/${i === 0 && o.logo ? 'logo' : 'gambar' + (i + 1)}.png`, data: g.png })),
      );
    }
    return buildZipStore(files.map((f) => ({ name: f.name, data: Buffer.isBuffer(f.data) ? f.data : Buffer.from(f.data, 'utf8') })));
  }
  return { sel, gabung, tinggi, buat };
}

module.exports = { lembarBergaya, xmlEsc };
