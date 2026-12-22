"""
Indian registration format correction. The OCR model is global and was not trained for India (its region list has no
India), so it confuses O with 0, I with 1 and so on. Indian plates have a fixed shape, which fixes most of that:

  standard   SS DD L{1,2} DDDD     state code, district number, series letters, four digits (9 or 10 characters)
  BH series  DD BH DDDD L{1,2}     year, BH, four digits, one or two letters

Only texts of 9 or 10 characters that are not already a valid plate shape are corrected (shorter ones lost a character; guessing it would be inventing).
The first two letters are snapped to a valid state or union territory code when exactly one valid code differs by a
single letter.
"""

STATES = {
    "AN", "AP", "AR", "AS", "BR", "CG", "CH", "DD", "DL", "DN", "GA", "GJ", "HP", "HR", "JH", "JK", "KA", "KL",
    "LA", "LD", "MH", "ML", "MN", "MP", "MZ", "NL", "OD", "OR", "PB", "PY", "RJ", "SK", "TN", "TR", "TS", "UK",
    "UP", "WB",
    "TG",
}
TO_DIGIT = {"O": "0", "Q": "0", "D": "0", "I": "1", "L": "1", "Z": "2", "S": "5", "B": "8", "G": "6"}
TO_LETTER = {"0": "O", "1": "I", "2": "Z", "5": "S", "8": "B", "6": "G", "4": "A"}


def _d(c: str) -> str:
    return TO_DIGIT.get(c, c)


def _l(c: str) -> str:
    return TO_LETTER.get(c, c)


# Letters a plate reader mixes up; a snap is only made along one of these pairs.
CONFUSED = {frozenset(p) for p in ("IJ", "VW", "HN", "UV", "OQ", "OD", "CG", "EF", "BR", "KX", "MN", "TY")}


def _state(two: str) -> str:
    if two in STATES:
        return two
    near = []
    for s in STATES:
        diff = [(a, b) for a, b in zip(s, two) if a != b]
        if len(diff) == 1 and frozenset(diff[0]) in CONFUSED:
            near.append(s)
    return near[0] if len(near) == 1 else two


import re

# Shapes of a plate as issued: state, district, series letters, four digits; or the BH series.
STRICT = re.compile(r"^(?:[A-Z]{2}\d{2}[A-Z]{1,2}\d{4}|\d{2}BH\d{4}[A-Z]{1,2})$")
# Older and special plates: one-digit district (Delhi style `DL1SAB1234`), up to three letters, shorter numbers.
LOOSE = re.compile(r"^[A-Z]{2}\d{1,2}[A-Z]{1,3}\d{1,4}$")


def is_strict(text: str) -> bool:
    return bool(STRICT.match(text))


def fix(text: str) -> str:
    """Repairs look-alike characters. A text that already has a valid plate shape keeps its digits and letters; only
    a state code that does not exist is snapped to a close one."""
    t = "".join(ch for ch in text.upper() if ch.isalnum())
    if t[2:4] == "BH" and STRICT.match(t):
        return t
    if LOOSE.match(t) or STRICT.match(t):
        # Already shaped like a plate: only a state code that does not exist is repaired.
        return _state(t[:2]) + t[2:]
    if len(t) not in (9, 10):
        return t
    if t[2:4] == "BH" or (t[2] == "8" and t[3] == "H"):
        head = "".join(_d(c) for c in t[:2])
        digits = "".join(_d(c) for c in t[4:8])
        tail = "".join(_l(c) for c in t[8:])
        return f"{head}BH{digits}{tail}"
    series = len(t) - 8
    state = _state("".join(_l(c) for c in t[:2]))
    dist = "".join(_d(c) for c in t[2:4])
    mid = "".join(_l(c) for c in t[4 : 4 + series])
    num = "".join(_d(c) for c in t[4 + series :])
    return f"{state}{dist}{mid}{num}"
