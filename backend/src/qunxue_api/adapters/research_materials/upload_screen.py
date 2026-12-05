"""Deterministic automatic checks; never claim antivirus or semantic truth detection."""

from io import BytesIO
from zipfile import BadZipFile, ZipFile

from qunxue_api.modules.research_materials import MaterialParseError


def screen_course_upload(filename, content, *, inspect_xml=True):
    suffix = filename.rsplit(".", 1)[-1].lower()
    if content.startswith((b"MZ", b"\x7fELF")):
        raise MaterialParseError("upload_rejected", "文件包含不支持的可执行内容。")
    if suffix not in {"docx", "pptx"}:
        return
    try:
        with ZipFile(BytesIO(content)) as archive:
            if len(archive.infolist()) > 10000:
                raise ValueError("too many members")
            if sum(item.file_size for item in archive.infolist()) > 64 * 1024 * 1024:
                raise ValueError("expanded archive too large")
            for member in archive.infolist():
                name = member.filename.lower().replace("\\", "/")
                if (name.startswith("/") or ".." in name.split("/") or member.flag_bits & 1
                        or any(part in name for part in (
                            "vbaproject", "/activex/", "/embeddings/",
                        ))):
                    raise ValueError("active or ambiguous member")
                if member.file_size > 16 * 1024 * 1024:
                    raise ValueError("oversized member")
                if inspect_xml and name.endswith((".xml", ".rels")):
                    reject_xml_declarations(archive.read(member))
    except (BadZipFile, ValueError, RuntimeError) as error:
        raise MaterialParseError(
            "upload_rejected", "文件安全检查未通过，请移除宏、嵌入对象或异常结构后重新上传。"
        ) from error


def reject_xml_declarations(data):
    upper = data.upper().replace(b"\x00", b"")
    if b"<!DOCTYPE" in upper or b"<!ENTITY" in upper:
        raise MaterialParseError("upload_rejected", "文件包含不支持的XML实体声明。")
