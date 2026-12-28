import importlib.util
import json
import sys
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path
from zipfile import ZipFile

from docx import Document


sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"


def module(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


processing = module("process_inputs")


def item(kind, earned, maximum):
    return {"question": {"type": kind, "max": Decimal(maximum)}, "earned": Decimal(earned), "correct": Decimal(earned) == Decimal(maximum)}


class BreakdownRuleTests(unittest.TestCase):
    def test_a_mixed_skill_counts_objective_questions_and_scores_the_essay(self):
        items = [item("선다형", 5, 5), item("선다형", 0, 5), item("단답형", 5, 5), item("서술형", 17, 20)]
        self.assertEqual({"objCorrect": 2, "objTotal": 3, "essayEarned": Decimal(17), "essayMax": Decimal(20)}, processing.skill_breakdown(items))

    def test_objective_only_and_essay_only_skills(self):
        self.assertEqual({"objCorrect": 5, "objTotal": 5, "essayEarned": 0, "essayMax": 0},
                         processing.skill_breakdown([item("선다형", 5, 5) for _ in range(5)]))
        self.assertEqual({"objCorrect": 0, "objTotal": 0, "essayEarned": Decimal(20), "essayMax": Decimal(20)},
                         processing.skill_breakdown([item("서술형", 20, 20)]))

    def test_the_breakdown_adds_up_to_the_skill_score(self):
        items = [item("객관식", 5, 5), item("단답형", 0, 5), item("서술형", 12, 20)]
        shown = processing.skill_breakdown(items)
        self.assertEqual(sum(i["earned"] for i in items), shown["objCorrect"] * 5 + shown["essayEarned"])
        self.assertEqual(sum(i["question"]["max"] for i in items), shown["objTotal"] * 5 + shown["essayMax"])

    def test_a_track_is_typed_only_when_every_one_of_its_questions_has_a_known_type(self):
        by_track = {
            "가": [{"type": "선다형"}, {"type": " 서술형 "}],
            "나": [{"type": "선다형"}, {"type": ""}],
            "다": [{"type": "알 수 없는 유형"}],
            "라": [{}],
            "마": [],
        }
        self.assertEqual({"가"}, processing.typed_tracks_of(by_track))


class BreakdownPipelineTests(unittest.TestCase):
    SKILLS = {"소프트웨어 설계": "선다형", "데이터 처리": "선다형", "테스트": "단답형", "운영 안정성": "서술형"}

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        with ZipFile(ROOT / "public" / "mock-inputs" / "contoso-2030-normal.zip") as archive:
            archive.extractall(self.directory)

    def edit_types(self, track_file, change):
        """해설지의 문항 표마다 change(핵심스킬 이름, 유형 행)을 불러 유형 칸을 고친다. 행을 지우려면 None을 돌려준다."""
        path = self.directory / f"03_해설지_{track_file}.docx"
        document = Document(path)
        for table in document.tables:
            rows = {row.cells[0].text.strip(): row for row in table.rows if len(row.cells) == 2}
            kind = change(rows["핵심스킬"].cells[1].text.strip())
            if kind is None:
                rows["문항 유형"]._tr.getparent().remove(rows["문항 유형"]._tr)
            else:
                rows["문항 유형"].cells[1].text = kind
        document.save(path)

    def process(self):
        return json.loads(json.dumps(processing.process(self.directory, "2030-1", "test-run"), default=processing.json_default))

    def skills_of(self, result, track):
        return [skill for candidate in result["candidates"] if candidate["track"] == track for skill in candidate["skills"]]

    def test_the_mock_bundle_has_only_essay_questions_so_every_skill_shows_the_essay_score(self):
        result = self.process()
        self.assertGreater(len(result["candidates"]), 0)
        for candidate in result["candidates"]:
            for skill in candidate["skills"]:
                with self.subTest(f"{candidate['track']} / {skill['title']}"):
                    self.assertEqual({"objCorrect": 0, "objTotal": 0, "essayEarned": skill["earned"], "essayMax": skill["max"]}, skill["breakdown"])

    def test_question_types_in_the_word_file_split_each_skill_into_objective_and_essay(self):
        self.edit_types("SW개발", lambda skill: self.SKILLS[skill])
        skills = self.skills_of(self.process(), "SW개발")
        self.assertGreater(len(skills), 0)
        for skill in skills:
            with self.subTest(skill["title"]):
                if self.SKILLS[skill["title"]] == "서술형":
                    expected = {"objCorrect": 0, "objTotal": 0, "essayEarned": skill["earned"], "essayMax": skill["max"]}
                else:
                    expected = {"objCorrect": skill["correctCount"], "objTotal": 1, "essayEarned": 0, "essayMax": 0}
                self.assertEqual(expected, skill["breakdown"])

    def test_one_unknown_type_leaves_the_whole_track_without_a_breakdown_but_not_the_other_tracks(self):
        self.edit_types("SW개발", lambda skill: "기타" if skill == "테스트" else "선다형")
        result = self.process()
        for skill in self.skills_of(result, "SW개발"):
            self.assertNotIn("breakdown", skill, skill["title"])
        self.assertTrue(all("breakdown" in skill for skill in self.skills_of(result, "AA") + self.skills_of(result, "Cloud")))

    def test_an_empty_type_cell_means_no_breakdown(self):
        self.edit_types("Cloud", lambda skill: "")
        skills = self.skills_of(self.process(), "Cloud")
        self.assertGreater(len(skills), 0)
        self.assertTrue(all("breakdown" not in skill for skill in skills))

    def test_a_word_file_without_the_type_row_means_no_breakdown(self):
        self.edit_types("Cloud", lambda skill: None)
        skills = self.skills_of(self.process(), "Cloud")
        self.assertGreater(len(skills), 0)
        self.assertTrue(all("breakdown" not in skill for skill in skills))


if __name__ == "__main__":
    unittest.main()
