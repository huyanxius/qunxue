from io import BytesIO
from zipfile import ZipFile

import pytest

from qunxue_api.adapters.research_materials.upload_screen import screen_course_upload
from qunxue_api.modules.research_materials import MaterialParseError


@pytest.mark.parametrize("name,content", [
    ("word/vbaProject.bin", b"synthetic"),
    ("word/embeddings/object.bin", b"synthetic"),
    ("../outside.xml", b"synthetic"),
    ("word/document.xml", b'<!DOCTYPE x [<!ENTITY y "synthetic">]><x/>'),
])
def test_rejects_active_packages_and_xml_declarations(name, content):
    payload = BytesIO()
    with ZipFile(payload, "w") as archive:
        archive.writestr(name, content)
    with pytest.raises(MaterialParseError):
        screen_course_upload("synthetic.docx", payload.getvalue())


def test_plain_text_and_normal_package_remain_accepted():
    screen_course_upload("synthetic.txt", b"normal research")
    payload = BytesIO()
    with ZipFile(payload, "w") as archive:
        archive.writestr("word/document.xml", b"<document/>")
    screen_course_upload("synthetic.docx", payload.getvalue())
