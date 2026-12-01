import { Markdown, MarkdownManager } from '@tiptap/markdown'
import StarterKit from '@tiptap/starter-kit'
import {
  AlignmentType,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
} from 'docx'

import type { DocumentExportInput, ExportCitation } from './documentExport'

const markdownManager = new MarkdownManager({ extensions: [StarterKit, Markdown] })

function textRuns(content: Array<Record<string, unknown>> | undefined): TextRun[] {
  return (content ?? []).flatMap((node) => {
    if (node.type === 'text') {
      const marks = Array.isArray(node.marks) ? node.marks as Array<{ type?: string }> : []
      return [new TextRun({
        text: String(node.text ?? ''),
        bold: marks.some((mark) => mark.type === 'bold'),
        italics: marks.some((mark) => mark.type === 'italic'),
      })]
    }
    return textRuns(Array.isArray(node.content) ? node.content as Array<Record<string, unknown>> : undefined)
  })
}

function markdownParagraphs(source: string): Paragraph[] {
  const parsed = markdownManager.parse(source)
  return (parsed.content ?? []).map((node) => {
    const attrs = node.attrs as { level?: number } | undefined
    if (node.type === 'heading') {
      const heading = attrs?.level === 1 ? HeadingLevel.HEADING_1
        : attrs?.level === 2 ? HeadingLevel.HEADING_2
          : HeadingLevel.HEADING_3
      return new Paragraph({ heading, children: textRuns(node.content as Array<Record<string, unknown>> | undefined) })
    }
    return new Paragraph({ children: textRuns(node.content as Array<Record<string, unknown>> | undefined) })
  })
}

export async function buildDocxExport(
  input: DocumentExportInput & { bibliographyText: string },
  warnings: ExportCitation[],
) {
  const isAsa = input.templateId === 'asa'
  const font = isAsa ? 'Times New Roman' : '宋体'
  const children: Paragraph[] = [
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 720 },
      children: [new TextRun({ text: input.title, bold: true, size: isAsa ? 32 : 40 })],
    }),
  ]
  for (const section of input.sections) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(section.title)] }))
    children.push(...markdownParagraphs(section.markdown))
  }
  children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('参考文献')] }))
  children.push(...input.bibliographyText.split(/\n+/).filter(Boolean).map((entry) => new Paragraph(entry)))
  if (warnings.length) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun('引用异常')] }))
    children.push(...warnings.map((citation) => new Paragraph(`${citation.sourceId} · ${citation.state}`)))
  }

  const document = new Document({
    styles: {
      default: {
        document: { run: { font, size: 24 }, paragraph: { spacing: { line: isAsa ? 480 : 432 } } },
      },
    },
    sections: [{
      properties: {
        page: {
          size: isAsa ? { width: 12240, height: 15840 } : { width: 11906, height: 16838 },
          margin: isAsa
            ? { top: 1440, right: 1440, bottom: 1440, left: 1440 }
            : { top: 1417, right: 1361, bottom: 1361, left: 1361 },
        },
      },
      children,
    }],
  })
  return await Packer.toBlob(document)
}
