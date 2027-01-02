// 生成“ONT件数记录表”Excel（.xlsx）。弹窗的“导出Excel”和后台“盯新计划”自动导出都用它。
// makeWorkbookBytes(groups, total, date)：groups = [{ label: "八组1-3", qty: 120 }]，返回 xlsx 文件内容（Uint8Array）。
// 组名写成“红组1-5”而中间有跳号时，返回“（1、3、5）”；连续的、本来就逐个写出来的返回空。
function exactNumbers(label, files) {
  const nums = [...new Set(files.map(f => f.number).filter(Number.isFinite))].sort((a,b)=>a-b);
  if (nums.length < 2 || !label.endsWith(`${nums[0]}-${nums.at(-1)}`)) return "";
  return nums.at(-1) - nums[0] + 1 === nums.length ? "" : `（${nums.join("、")}）`;
}
function xmlEscape(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function inlineCell(ref, value, style=0) {
  return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(value)}</t></is></c>`;
}
function numberCell(ref, value, style=0) {
  return `<c r="${ref}" s="${style}"><v>${Number(value)}</v></c>`;
}
function concatBytes(parts) {
  const size=parts.reduce((n,p)=>n+p.length,0), out=new Uint8Array(size); let offset=0;
  for (const part of parts) { out.set(part,offset); offset+=part.length; }
  return out;
}
function makeStoredZip(files) {
  const encoder=new TextEncoder(), localParts=[], centralParts=[]; let offset=0;
  const crcTable=Array.from({length:256},(_,n)=>{let c=n;for(let k=0;k<8;k++)c=(c&1)?(0xEDB88320^(c>>>1)):(c>>>1);return c>>>0;});
  const crc32=bytes=>{let c=0xFFFFFFFF;for(const b of bytes)c=crcTable[(c^b)&0xFF]^(c>>>8);return (c^0xFFFFFFFF)>>>0;};
  for (const file of files) {
    const name=encoder.encode(file.name), data=encoder.encode(file.text), crc=crc32(data);
    const local=new Uint8Array(30+name.length+data.length), lv=new DataView(local.buffer);
    lv.setUint32(0,0x04034B50,true); lv.setUint16(4,20,true); lv.setUint16(6,0x0800,true); lv.setUint16(8,0,true);
    lv.setUint16(10,0,true); lv.setUint16(12,0x0021,true); lv.setUint32(14,crc,true); lv.setUint32(18,data.length,true); lv.setUint32(22,data.length,true);
    lv.setUint16(26,name.length,true); lv.setUint16(28,0,true); local.set(name,30); local.set(data,30+name.length); localParts.push(local);
    const central=new Uint8Array(46+name.length), cv=new DataView(central.buffer);
    cv.setUint32(0,0x02014B50,true); cv.setUint16(4,20,true); cv.setUint16(6,20,true); cv.setUint16(8,0x0800,true); cv.setUint16(10,0,true);
    cv.setUint16(12,0,true); cv.setUint16(14,0x0021,true); cv.setUint32(16,crc,true); cv.setUint32(20,data.length,true); cv.setUint32(24,data.length,true);
    cv.setUint16(28,name.length,true); cv.setUint16(30,0,true); cv.setUint16(32,0,true); cv.setUint16(34,0,true); cv.setUint16(36,0,true);
    cv.setUint32(38,0,true); cv.setUint32(42,offset,true); central.set(name,46); centralParts.push(central);
    offset+=local.length;
  }
  const centralDirectory=concatBytes(centralParts), centralOffset=offset;
  const end=new Uint8Array(22), ev=new DataView(end.buffer);
  ev.setUint32(0,0x06054B50,true); ev.setUint16(4,0,true); ev.setUint16(6,0,true); ev.setUint16(8,files.length,true); ev.setUint16(10,files.length,true);
  ev.setUint32(12,centralDirectory.length,true); ev.setUint32(16,centralOffset,true); ev.setUint16(20,0,true);
  return concatBytes([...localParts,centralDirectory,end]);
}
function makeWorkbookBytes(groups,total,date) {
  const lastRow=Math.max(37,6+groups.length);
  const serial=(Date.parse(`${date}T00:00:00Z`)-Date.UTC(1899,11,30))/86400000;
  const rows=[];
  rows.push(`<row r="1" ht="24" customHeight="1">${inlineCell("A1","ONT件数记录表",1)}</row>`);
  rows.push(`<row r="3">${inlineCell("A3","日期",2)}${Number.isFinite(serial)?numberCell("B3",serial,7):inlineCell("B3",date,2)}</row>`);
  rows.push(`<row r="4">${inlineCell("A4","总件数",2)}<c r="B4" s="3"><f>SUM(B7:B${lastRow})</f><v>${total}</v></c></row>`);
  rows.push(`<row r="6" ht="24" customHeight="1">${inlineCell("A6","备注（计划）",4)}${inlineCell("B6","件数",4)}</row>`);
  groups.forEach((group,index)=>{
    const r=index+7;
    rows.push(`<row r="${r}" ht="22" customHeight="1">${inlineCell(`A${r}`,group.label,5)}${numberCell(`B${r}`,group.qty,6)}</row>`);
  });
  for (let r=7+groups.length;r<=lastRow;r++) rows.push(`<row r="${r}" ht="22" customHeight="1"><c r="A${r}" s="5"/><c r="B${r}" s="6"/></row>`);
  const sheet=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`+
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">`+
    `<dimension ref="A1:B${lastRow}"/><sheetViews><sheetView workbookViewId="0"><selection activeCell="A1" sqref="A1"/></sheetView></sheetViews>`+
    `<sheetFormatPr defaultRowHeight="21"/><cols><col min="1" max="1" width="42" customWidth="1"/><col min="2" max="2" width="14" customWidth="1"/></cols>`+
    `<sheetData>${rows.join("")}</sheetData><mergeCells count="1"><mergeCell ref="A1:B1"/></mergeCells>`+
    `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/></worksheet>`;
  const styles=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`+
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><numFmts count="1"><numFmt numFmtId="164" formatCode="mm/dd/yyyy"/></numFmts>`+
    `<fonts count="4"><font><sz val="11"/><name val="Arial"/><color rgb="FF243247"/></font><font><b/><sz val="15"/><name val="Arial"/><color rgb="FF243247"/></font><font><b/><sz val="11"/><name val="Arial"/><color rgb="FF243247"/></font><font><b/><sz val="11"/><name val="Arial"/><color rgb="FFFFFFFF"/></font></fonts>`+
    `<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF24476B"/><bgColor indexed="64"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFF2CC"/><bgColor indexed="64"/></patternFill></fill></fills>`+
    `<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top/><bottom style="thin"><color rgb="FFD9E0E8"/></bottom><diagonal/></border><border><left style="thin"><color rgb="FFD9E0E8"/></left><right style="thin"><color rgb="FFD9E0E8"/></right><top style="thin"><color rgb="FFD9E0E8"/></top><bottom style="thin"><color rgb="FFD9E0E8"/></bottom><diagonal/></border></borders>`+
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`+
    `<cellXfs count="9"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0"/><xf numFmtId="3" fontId="2" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="3" fillId="2" borderId="0" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0"/><xf numFmtId="3" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="right"/></xf><xf numFmtId="164" fontId="0" fillId="3" borderId="2" xfId="0" applyNumberFormat="1"/></cellXfs>`+
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium2" defaultPivotStyle="PivotStyleLight16"/></styleSheet>`;
  const contentTypes=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
  const rootRels=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
  const workbook=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="件数记录" sheetId="1" r:id="rId1"/></sheets><calcPr calcId="191029" calcMode="auto"/></workbook>`;
  const workbookRels=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
  const zip=makeStoredZip([
    {name:"[Content_Types].xml",text:contentTypes},{name:"_rels/.rels",text:rootRels},
    {name:"xl/workbook.xml",text:workbook},{name:"xl/_rels/workbook.xml.rels",text:workbookRels},
    {name:"xl/styles.xml",text:styles},{name:"xl/worksheets/sheet1.xml",text:sheet}
  ]);
  return zip;
}
