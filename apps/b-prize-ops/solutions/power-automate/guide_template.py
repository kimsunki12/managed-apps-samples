"""Fabrikam '현장이벤트 공유' 업무가이드 Word 양식(.docx)을 만든다.

입력 칸은 Word 콘텐츠 컨트롤(제목=필드명)로 만들어 'Word Online - 양식 채우기' 동작이 채운다.
  - 일반 텍스트: {{필드}} 표시를 쓴 자리
  - 반복 행: 극장 수량 표의 {{극장}}/{{수량}} 행 (필드명 '극장목록')
  - 이미지: '특전이미지'
고정 문구(지급 방법, 고지문 등)는 문서에 그대로 들어가므로, 양식 변경은 생성된 .docx 를 Word 에서 고치면 된다.

사용법: python guide_template.py [out.docx]
"""
import re
import struct
import sys
import zlib
from io import BytesIO

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

import guide_flow

CONFIG = {
    "font": "Malgun Gothic",
    "red": RGBColor(0xE7, 0x1A, 0x0F),
    "blue": RGBColor(0x1F, 0x3F, 0xD6),
    "gray": RGBColor(0x66, 0x66, 0x66),
    "image_size_cm": (6.0, 3.6),
    **{k: guide_flow.CONFIG[k] for k in ("pay_method", "app_qr_note", "dispose_note", "footer")},
}
W15 = "http://schemas.microsoft.com/office/word/2012/wordml"
FIELD = re.compile(r"\{\{(.+?)\}\}")
_ids = iter(range(1001, 9999))
# 워크플로는 컨트롤 ID로 값을 넣으므로, 나중에 추가한 칸은 기존 ID가 밀리지 않게 번호를 고정한다
FIXED_IDS = {"행랑": 1025}


def placeholder_png(w=280, h=180):
    """회색 자리표시 이미지 (실제 이미지는 워크플로가 넣는다)."""
    raw = b"".join(b"\x00" + b"\xd9\xd9\xd9" * w for _ in range(h))

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def sdt_pr(title, kind=None):
    pr = OxmlElement("w:sdtPr")
    cid = FIXED_IDS[title] if title in FIXED_IDS else next(_ids)
    for tag, val in (("w:alias", title), ("w:tag", title), ("w:id", str(cid))):
        e = OxmlElement(tag)
        e.set(qn("w:val"), val)
        pr.append(e)
    if kind is not None:
        pr.append(kind)
    return pr


def wrap(el, title, kind):
    """el 을 콘텐츠 컨트롤로 감싼다."""
    sdt, content = OxmlElement("w:sdt"), OxmlElement("w:sdtContent")
    sdt.append(sdt_pr(title, kind))
    el.addprevious(sdt)
    content.append(el)
    sdt.append(content)
    return sdt


def w15(tag):
    from lxml import etree
    return etree.Element(f"{{{W15}}}{tag}", nsmap={"w15": W15})


def font(run, size=None, bold=False, italic=False, color=None):
    run.font.name = CONFIG["font"]
    run._element.get_or_add_rPr().get_or_add_rFonts().set(qn("w:eastAsia"), CONFIG["font"])
    if size:
        run.font.size = Pt(size)
    run.bold, run.italic = bold, italic
    if color:
        run.font.color.rgb = color
    return run


def para(container, text, size=10, align=None, space=2, **style):
    """text 의 {{필드}} 는 일반 텍스트 컨트롤이 된다. style 은 필드에도 적용."""
    p = container.add_paragraph()
    p.paragraph_format.space_after = Pt(space)
    p.paragraph_format.space_before = Pt(0)
    p.paragraph_format.line_spacing = Pt(max(size, 4) * 1.3)
    if align:
        p.alignment = align
    for part in FIELD.split(text):
        pass
    pos = 0
    for m in FIELD.finditer(text):
        if m.start() > pos:
            font(p.add_run(text[pos:m.start()]), size, **style)
        field_style = dict(style, **FIELD_STYLE.get(m.group(1), {}))
        r = font(p.add_run(f"[{m.group(1)}]"), size, **field_style)
        wrap(r._element, m.group(1), OxmlElement("w:text"))
        pos = m.end()
    if pos < len(text):
        font(p.add_run(text[pos:]), size, **style)
    return p


FIELD_STYLE = {"경품내용": {"bold": True, "color": CONFIG["blue"]}, "증정기준": {"bold": True}}


def cell_text(cell, text, size=10, align=None, **style):
    cell.paragraphs[0]._element.getparent().remove(cell.paragraphs[0]._element)
    return para(cell, text, size, align, 0, **style)


def borders(table, sz=6):
    tbl_pr = table._element.tblPr
    b = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        e = OxmlElement(f"w:{edge}")
        for k, v in (("val", "single"), ("sz", str(sz)), ("color", "333333")):
            e.set(qn(f"w:{k}"), v)
        b.append(e)
    # Word 웹은 tblPr 자식 순서를 엄격히 따지므로 정해진 위치에 넣는다
    after = [qn(f"w:{t}") for t in ("shd", "tblLayout", "tblCellMar", "tblLook", "tblCaption", "tblDescription")]
    nxt = next((c for c in tbl_pr if c.tag in after), None)
    nxt.addprevious(b) if nxt is not None else tbl_pr.append(b)


def shade(cell, fill="D9D9D9"):
    s = OxmlElement("w:shd")
    for k, v in (("val", "clear"), ("color", "auto"), ("fill", fill)):
        s.set(qn(f"w:{k}"), v)
    cell._element.get_or_add_tcPr().append(s)


def vcenter(cell):
    v = OxmlElement("w:vAlign")
    v.set(qn("w:val"), "center")
    cell._element.get_or_add_tcPr().append(v)


def widths(table, cms):
    """Word 웹은 셀 너비 대신 표 격자(gridCol)·표 너비를 보므로 모두 지정한다."""
    table.autofit = False
    for g, w in zip(table._tbl.tblGrid.findall(qn("w:gridCol")), cms):
        g.set(qn("w:w"), str(int(Cm(w).twips)))
    tbl_pr = table._tbl.tblPr
    tw = tbl_pr.find(qn("w:tblW"))
    if tw is None:
        tw = OxmlElement("w:tblW")
        tbl_pr.find(qn("w:tblStyle")).addnext(tw) if tbl_pr.find(qn("w:tblStyle")) is not None else tbl_pr.insert(0, tw)
    tw.set(qn("w:w"), str(int(Cm(sum(cms)).twips)))
    tw.set(qn("w:type"), "dxa")
    for row in table.rows:
        for c, w in zip(row.cells, cms):
            c.width = Cm(w)


def build():
    doc = Document()
    normal = doc.styles["Normal"].paragraph_format
    normal.line_spacing, normal.space_after, normal.space_before = 1.0, Pt(0), Pt(0)
    sec = doc.sections[0]
    sec.header_distance = sec.footer_distance = Cm(0.5)
    for g in sec._sectPr.findall(qn("w:docGrid")):
        sec._sectPr.remove(g)  # 한글 문서 격자에 줄이 맞춰지면 줄 간격이 커진다
    sec.orientation = WD_ORIENT.LANDSCAPE
    sec.page_width, sec.page_height = Cm(29.7), Cm(21.0)
    for side in ("left_margin", "right_margin", "top_margin", "bottom_margin"):
        setattr(sec, side, Cm(1.0))
    doc.paragraphs[0]._element.getparent().remove(doc.paragraphs[0]._element) if doc.paragraphs else None

    logo = para(doc, "Fabrikam", 20, WD_ALIGN_PARAGRAPH.RIGHT, 0, bold=True, italic=True, color=CONFIG["red"])
    bdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    for k, v in (("val", "single"), ("sz", "18"), ("color", "E71A0F"), ("space", "1")):
        bottom.set(qn(f"w:{k}"), v)
    bdr.append(bottom)
    logo._element.get_or_add_pPr().append(bdr)

    frame = doc.add_table(rows=1, cols=3)
    frame.alignment = WD_TABLE_ALIGNMENT.CENTER
    borders(frame)
    widths(frame, (1.8, 14.7, 10.8))
    lbl, left, right = frame.rows[0].cells
    cell_text(lbl, "내용", 11, WD_ALIGN_PARAGRAPH.CENTER)
    vcenter(lbl)

    left.paragraphs[0]._element.getparent().remove(left.paragraphs[0]._element)
    para(left, "안녕하십니까, {{인사_담당자}}입니다.", 12, space=0)
    para(left, "<{{인사_영화}}> 현장 이벤트 관련하여 공유 드립니다.", 12, space=6)
    para(left, "■  영화 : <{{영화}}>", 10.5)
    para(left, "■  경품 내용 : {{경품내용}}", 10.5)
    para(left, "■  증정 기간 : {{증정기간}}", 10.5, space=0)
    para(left, "      {{입고일정}}", 10.5)
    para(left, "■  증정 기준 : {{증정기준}}", 10.5)
    para(left, "■  고객 안내 : {{고객안내}}", 10.5)
    para(left, "■  특전이미지", 10.5, space=0)
    img_p = left.add_paragraph()
    img_p.paragraph_format.left_indent = Cm(0.8)
    w, h = CONFIG["image_size_cm"]
    img_p.add_run().add_picture(BytesIO(placeholder_png()), width=Cm(w), height=Cm(h))
    wrap(img_p._element, "특전이미지", OxmlElement("w:picture"))
    para(left, "※ 경품 (지급/회수 방법)", 9, italic=True, color=CONFIG["blue"])

    pay = left.add_table(rows=3, cols=4)
    borders(pay, 4)
    widths(pay, (2.8, 4.6, 3.3, 3.3))
    r0, r1, r2 = pay.rows
    cell_text(r0.cells[0], "경품 지급 방법", 8.5, WD_ALIGN_PARAGRAPH.CENTER)
    m = r0.cells[1].merge(r0.cells[3])
    cell_text(m, CONFIG["pay_method"], 8.5)
    para(m, CONFIG["app_qr_note"], 8.5, space=0, color=CONFIG["blue"])
    cell_text(r1.cells[0], "경품 (회수/폐기)", 8.5, WD_ALIGN_PARAGRAPH.CENTER)
    cell_text(r1.cells[1], "{{회수}} 회수: 배급사 회수 {{배급사}}", 8.5)
    cell_text(r1.cells[2], "{{행랑}} 회수: 행랑 발송", 8.5)
    cell_text(r1.cells[3], "{{폐기}} 폐기: 자체 폐기", 8.5)
    cell_text(r2.cells[0], "담당자", 8.5, WD_ALIGN_PARAGRAPH.CENTER)
    m = r2.cells[1].merge(r2.cells[3])
    cell_text(m, "{{담당자}}", 8.5, WD_ALIGN_PARAGRAPH.CENTER)
    para(left, CONFIG["dispose_note"], 8.5, italic=True, color=CONFIG["blue"])

    right.paragraphs[0]._element.getparent().remove(right.paragraphs[0]._element)
    para(right, "■ 경품입고수량", 11, bold=True)
    qty = right.add_table(rows=3, cols=2)
    borders(qty, 4)
    widths(qty, (5.5, 3.5))
    h0, h1 = qty.rows[0].cells
    cell_text(h0, "극장", 10, WD_ALIGN_PARAGRAPH.CENTER)
    cell_text(h1, "{{경품명}}", 10, WD_ALIGN_PARAGRAPH.CENTER)
    shade(h0), shade(h1)
    cell_text(qty.rows[1].cells[0], "{{극장}}", 10)
    cell_text(qty.rows[1].cells[1], "{{수량}}", 10, WD_ALIGN_PARAGRAPH.RIGHT)
    t0, t1 = qty.rows[2].cells
    cell_text(t0, "합계", 10, WD_ALIGN_PARAGRAPH.CENTER)
    cell_text(t1, "{{합계}}", 10, WD_ALIGN_PARAGRAPH.RIGHT, bold=True)
    shade(t0)
    item = wrap(qty.rows[1]._tr, "극장행", w15("repeatingSectionItem"))
    wrap(item, "극장목록", w15("repeatingSection"))
    para(right, "", 4)

    spacer = doc.add_paragraph()
    spacer.paragraph_format.space_after = Pt(0)
    kw = doc.add_table(rows=1, cols=6)
    kw.alignment = WD_TABLE_ALIGNMENT.CENTER
    borders(kw)
    widths(kw, (1.8, 5.1, 5.1, 4.2, 4.2, 6.9))
    cells = kw.rows[0].cells
    cell_text(cells[0], "키워드", 11, WD_ALIGN_PARAGRAPH.CENTER)
    vcenter(cells[0])
    for c, f in zip(cells[1:], ("키워드_영화", "키워드_경품", "키워드_증정", "키워드_회수", "키워드_담당자")):
        cell_text(c, "# {{" + f + "}}", 10)
    para(doc, CONFIG["footer"], 6.5, color=CONFIG["gray"])
    return doc


def save(path):
    buf = BytesIO()
    build().save(buf)
    # w15(반복 섹션) 네임스페이스를 문서 루트에 선언해 Word 가 확실히 인식하게 한다
    import zipfile
    src = zipfile.ZipFile(BytesIO(buf.getvalue()))
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as out:
        for info in src.infolist():
            data = src.read(info.filename)
            if info.filename == "word/document.xml":
                xml = data.decode("utf-8")
                xml = re.sub(r' xmlns:w15="[^"]+"', "", xml)
                xml = xml.replace("<w:document ", f'<w:document xmlns:w15="{W15}" ', 1)
                data = xml.encode("utf-8")
            out.writestr(info, data)
    print("SAVED", path)


if __name__ == "__main__":
    save(sys.argv[1] if len(sys.argv) > 1 else "업무가이드_양식.docx")
