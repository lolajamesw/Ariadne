import sys, pathlib
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from app import analyzer, levels


class N:
    def __init__(self, type, text="", children=()): self.type, self.text, self.named_children = type, text, list(children)


def test_roles():
    f = lambda name, bases: levels.class_role({"name": name, "bases": bases})
    assert f("ParseError", ["ValueError"]) == "error" and f("Boom", ["Exception"]) == "error" and f("Thing", []) is None
    assert f("User", ["pydantic.BaseModel"]) == "model" and f("Settings", ["BaseSettings"]) == "model"
    assert f("Main", ["QMainWindow"]) == "ui" and f("Sidebar", ["tk.Frame"]) == "ui"


def test_stub_detection(monkeypatch=None):
    real = analyzer._text
    analyzer._text = lambda n: n.text
    try:
        assert analyzer._stub_doc(N("block", children=[N("pass_statement")])) == (True, "")
        assert analyzer._stub_doc(N("block", children=[N("comment"), N("pass_statement")]))[0] is True
        assert analyzer._stub_doc(N("block", children=[N("pass_statement"), N("return_statement")]))[0] is False
        doc = N("expression_statement", children=[N("string", '"""Does a thing.\n\nMore."""')])
        assert analyzer._stub_doc(N("block", children=[doc, N("pass_statement")])) == (True, "Does a thing.")
        assert analyzer._stub_doc(None) == (False, "")
    finally:
        analyzer._text = real


if __name__ == "__main__":
    for n, fn in list(globals().items()):
        if n.startswith("test_"): fn(); print("PASS", n)
