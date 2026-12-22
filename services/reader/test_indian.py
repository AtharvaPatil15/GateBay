import unittest

from indian import fix


class Fix(unittest.TestCase):
    def test_zero_and_o(self):
        self.assertEqual(fix("DLO6K3566"), "DL06K3566")
        self.assertEqual(fix("TNO8P1972"), "TN08P1972")

    def test_state_snap(self):
        self.assertEqual(fix("GI18X4169"), "GJ18X4169")
        self.assertEqual(fix("VB27GH9059"), "WB27GH9059")

    def test_digits_in_the_number(self):
        self.assertEqual(fix("KA19WY41I6"), "KA19WY4116")

    def test_bh_series(self):
        self.assertEqual(fix("25BH1329TC"), "25BH1329TC")
        self.assertEqual(fix("2SBH132ITC"), "25BH1321TC")

    def test_short_text_is_left_alone(self):
        self.assertEqual(fix("S26VD166"), "S26VD166")

    def test_unknown_state_stays(self):
        self.assertEqual(fix("XX12AB1234"), "XX12AB1234")

    def test_clean_plate_unchanged(self):
        self.assertEqual(fix("MH12AB1234"), "MH12AB1234")


if __name__ == "__main__":
    unittest.main()
