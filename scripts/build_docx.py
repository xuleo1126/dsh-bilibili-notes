#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Render a course-note JSON spec into a styled Word document."""
import json, sys, os
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.opc.constants import RELATIONSHIP_TYPE as RT

NAVY = RGBColor(0x17, 0x32, 0x4d)
BLUE = RGBColor(0x1b, 0x64, 0x93)
GRAY = RGBColor(0x5b, 0x66, 0x72)

def set_east_asia(run, name='微软雅黑'):
    run.font.name = name
    rpr = run._element.get_or_add_rPr()
    rfonts = rpr.get_or_add_rFonts()
    rfonts.set(qn('w:eastAsia'), name)

def setup(doc):
    sec = doc.sections[0]
    sec.page_width, sec.page_height = Cm(21), Cm(29.7)
    sec.top_margin = sec.bottom_margin = Cm(1.9)
    sec.left_margin = sec.right_margin = Cm(2.0)
    normal = doc.styles['Normal']
    normal.font.name = 'Calibri'
    normal.font.size = Pt(10.5)
    normal._element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), '微软雅黑')
    normal.paragraph_format.space_after = Pt(5)
    normal.paragraph_format.line_spacing = 1.25
    for name, size, color in [('Title', 26, NAVY), ('Heading 1', 18, NAVY), ('Heading 2', 14, BLUE), ('Heading 3', 11.5, NAVY)]:
        st = doc.styles[name]
        st.font.name = 'Calibri'; st.font.size = Pt(size); st.font.color.rgb = color; st.font.bold = True
        st._element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), '微软雅黑')
        st.paragraph_format.space_before = Pt(12 if name != 'Title' else 0)
        st.paragraph_format.space_after = Pt(6)
    for name in ['List Bullet', 'List Bullet 2', 'List Bullet 3']:
        try:
            doc.styles[name].font.size = Pt(10.5)
            doc.styles[name].paragraph_format.space_after = Pt(3)
        except KeyError: pass

def shade(cell, fill):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd'); shd.set(qn('w:fill'), fill); tcPr.append(shd)

def add_hyperlink(paragraph, text, url):
    try:
        part = paragraph.part; r_id = part.relate_to(url, RT.HYPERLINK, is_external=True)
        hyperlink = OxmlElement('w:hyperlink'); hyperlink.set(qn('r:id'), r_id)
        new_run = OxmlElement('w:r'); rPr = OxmlElement('w:rPr')
        c = OxmlElement('w:color'); c.set(qn('w:val'), '1B6493'); rPr.append(c)
        u = OxmlElement('w:u'); u.set(qn('w:val'), 'single'); rPr.append(u)
        new_run.append(rPr); t = OxmlElement('w:t'); t.text = str(text); new_run.append(t)
        hyperlink.append(new_run); paragraph._p.append(hyperlink)
    except Exception:
        paragraph.add_run(str(text))

def eyebrow(doc, text):
    p = doc.add_paragraph(); r = p.add_run(text); r.bold = True; r.font.size = Pt(10); r.font.color.rgb = BLUE; set_east_asia(r)
    p.paragraph_format.space_after = Pt(2)

def small(doc, text, italic=False):
    p = doc.add_paragraph(); r = p.add_run(str(text)); r.font.size = Pt(9); r.font.color.rgb = GRAY; r.italic = italic; set_east_asia(r)
    return p

def meta_table(doc, pairs):
    if not pairs: return
    t = doc.add_table(rows=0, cols=2); t.style = 'Table Grid'; t.alignment = WD_TABLE_ALIGNMENT.CENTER
    for key, val in pairs:
        cells = t.add_row().cells; cells[0].width = Cm(2.8); cells[1].width = Cm(13.0)
        shade(cells[0], 'EAF1F7')
        p = cells[0].paragraphs[0]; r = p.add_run(str(key)); r.bold = True; r.font.color.rgb = NAVY; set_east_asia(r)
        p = cells[1].paragraphs[0]; r = p.add_run(str(val)); set_east_asia(r)
    doc.add_paragraph()

def bullets(doc, items, style='List Bullet'):
    for it in items:
        if isinstance(it, dict):
            p = doc.add_paragraph(style=style); r = p.add_run(str(it.get('text',''))); set_east_asia(r)
        else:
            p = doc.add_paragraph(style=style); r = p.add_run(str(it)); set_east_asia(r)

def heading_with_rule(doc, text, level=1):
    p = doc.add_heading(text, level=level)
    pPr = p._p.get_or_add_pPr(); bdr = OxmlElement('w:pBdr'); bot = OxmlElement('w:bottom')
    bot.set(qn('w:val'), 'single'); bot.set(qn('w:sz'), '8'); bot.set(qn('w:color'), 'C7D5E2'); bot.set(qn('w:space'), '4'); bdr.append(bot); pPr.append(bdr)
    return p

def source_line(doc, url):
    p = doc.add_paragraph(); r = p.add_run('视频链接  '); r.font.size = Pt(9); r.font.color.rgb = GRAY; set_east_asia(r)
    add_hyperlink(p, url, url); return p

def render_note(spec):
    doc = Document(); setup(doc)
    eyebrow(doc, 'B站笔记  /  单视频知识笔记')
    doc.add_heading(spec['title'], level=0)
    small(doc, spec.get('subtitle', ''))
    meta_table(doc, spec.get('meta', []))
    doc.add_heading('一句话摘要', level=1)
    p = doc.add_paragraph(); r = p.add_run(spec['summary']); set_east_asia(r)
    doc.add_heading('核心知识', level=1)
    for i, ch in enumerate(spec['chapters'], 1):
        doc.add_heading(f'{i}. {ch["title"]}', level=2)
        bullets(doc, ch['points'])
    doc.add_heading('知识地图', level=1)
    small(doc, '下面的层级与前面的核心知识一一对应，可当作复习提纲。')
    p = doc.add_paragraph(); r = p.add_run('● ' + spec.get('mapRoot', spec['title'])); r.bold = True; r.font.color.rgb = NAVY; r.font.size = Pt(12); set_east_asia(r)
    for ch in spec['chapters']:
        p = doc.add_paragraph(style='List Bullet'); r = p.add_run(ch['title']); r.bold = True; set_east_asia(r)
        for point in ch['points']:
            p = doc.add_paragraph(style='List Bullet 2'); set_east_asia(p.add_run(point))
    doc.add_heading('弹幕与评论中的关注点', level=1)
    if spec.get('discussion'):
        small(doc, '以下是观众讨论的归纳，只反映关注点，不作为课程事实。', True)
        for d in spec['discussion']:
            doc.add_heading(d['theme'], level=3)
            p = doc.add_paragraph(); set_east_asia(p.add_run(d['note']))
    else: small(doc, '本次可取得的弹幕与评论样本不足，未归纳讨论主题。')
    doc.add_heading('资料范围与限制', level=1)
    bullets(doc, spec.get('coverage', []))
    for x in spec.get('limitations', []):
        p = doc.add_paragraph(style='List Bullet'); r = p.add_run(str(x)); r.italic = True; set_east_asia(r)
    doc.add_heading('来源', level=1)
    source_line(doc, spec.get('url', ''))
    small(doc, spec.get('generated', ''))
    return doc

def render_handbook(spec):
    doc = Document(); setup(doc)
    eyebrow(doc, 'B站笔记  /  学科学习手册')
    doc.add_heading(spec['subject'] + ' · 学习手册', level=0)
    small(doc, f"{len(spec['lessons'])} 节课程  ·  更新于 {spec.get('updatedAt','')}")
    doc.add_heading('学科知识地图', level=1)
    p = doc.add_paragraph(); r = p.add_run('● ' + spec['subject']); r.bold = True; r.font.color.rgb = NAVY; r.font.size = Pt(12); set_east_asia(r)
    for ls in spec['lessons']:
        p = doc.add_paragraph(style='List Bullet'); r = p.add_run(ls['title']); r.bold = True; set_east_asia(r)
        for i, ch in enumerate(ls['chapters'], 1):
            p = doc.add_paragraph(style='List Bullet 2'); set_east_asia(p.add_run(f"{i}. {ch['title']}"))
    doc.add_heading('课程笔记', level=1)
    for idx, ls in enumerate(spec['lessons'], 1):
        h = doc.add_heading(f"{idx:02d} · {ls['title']}", level=2)
        h.paragraph_format.page_break_before = True if idx > 1 else False
        small(doc, ls.get('dateLabel', ''))
        source_line(doc, ls.get('url', ''))
        p = doc.add_paragraph(); r = p.add_run(ls['summary']); r.bold = True; set_east_asia(r)
        for ch in ls['chapters']:
            doc.add_heading(ch['title'], level=3); bullets(doc, ch['points'])
    small(doc, spec.get('generated', ''))
    return doc

def render_overview(spec):
    doc = Document(); setup(doc)
    eyebrow(doc, 'B站笔记  /  课程知识地图')
    doc.add_heading('课程知识地图', level=0)
    small(doc, f"{spec.get('subjectCount', 0)} 个学科  ·  {spec.get('lessonCount', 0)} 节课程  ·  更新于 {spec.get('updatedAt','')}")
    doc.add_heading('学科总览', level=1)
    p = doc.add_paragraph(); r = p.add_run('● 课程知识地图'); r.bold = True; r.font.color.rgb = NAVY; r.font.size = Pt(12); set_east_asia(r)
    for s in spec['subjects']:
        p = doc.add_paragraph(style='List Bullet'); r = p.add_run(f"{s['name']}（{s['count']} 节）"); r.bold = True; set_east_asia(r)
        for t in s['lessons']:
            p = doc.add_paragraph(style='List Bullet 2'); set_east_asia(p.add_run(t))
    doc.add_heading('学科导航', level=1)
    for s in spec['subjects']:
        doc.add_heading(f"{s['name']}  ·  {s['count']} 节", level=2)
        small(doc, '学习手册：' + s['handbook'])
        bullets(doc, s['lessons'])
    small(doc, spec.get('generated', ''))
    return doc

def main():
    if len(sys.argv) != 3:
        print('usage: build_docx.py spec.json out.docx', file=sys.stderr); return 2
    with open(sys.argv[1], 'r', encoding='utf-8') as f: spec = json.load(f)
    kind = spec.get('kind')
    if kind == 'note': doc = render_note(spec)
    elif kind == 'handbook': doc = render_handbook(spec)
    elif kind == 'overview': doc = render_overview(spec)
    else: raise ValueError('unknown kind ' + str(kind))
    doc.save(sys.argv[2])
    check = Document(sys.argv[2])
    texts = [p.text for p in check.paragraphs if p.text.strip()]
    if len(texts) < 4 or spec.get('title', spec.get('subject', '知识地图')) not in texts and not any(spec.get('title', spec.get('subject', '知识地图')) in x for x in texts):
        raise RuntimeError('docx validation failed: missing title or too few paragraphs')
    print('OK')
    return 0

if __name__ == '__main__':
    raise SystemExit(main())
