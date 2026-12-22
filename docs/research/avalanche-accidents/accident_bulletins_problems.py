"""Avalanche problems from German bulletin wording: official headlines (since late 2012) and, before that, derived from the text."""
import re

ORDER = ["new_snow", "wind_slab", "persistent_weak_layers", "wet_snow", "gliding_snow"]
HEAD = [("new_snow", "neuschnee"), ("wind_slab", "triebschnee"), ("persistent_weak_layers", "altschnee"),
        ("wet_snow", r"nasse? ?(?:lawinen|schnee)|durchnäss|nassschnee"), ("gliding_snow", "gleitschnee")]


def from_title(title):
    """Official headline -> problem names; [] when it says that there is no distinct problem; None when it is not a headline."""
    t = title.lower().replace("neu- und", "neuschnee,").replace("nass- und gleit", "nasse lawinen, gleit")
    out = {p: m.start() for p, k in HEAD if (m := re.search(k, t))}
    if out:
        return sorted(out, key=out.get)
    return [] if re.search(r"kein ausgeprägtes|günstig|trockene lawinen", t) else None

# Wording for bulletins without official headlines, tuned on the bulletins of 2012-2023, which have both headline and text.
WORDING = [
    ("new_snow", r"\bneuschnee(?!mengen)|frisch gefallene|\bneu- und triebschnee"),
    ("wind_slab", r"triebschnee|schneeverfrachtung|verfrachtet|windverfracht"),
    ("persistent_weak_layers",
     r"(?:im|in den|in der|innerhalb (?:des|der)|schwache[nmrs]?|ungünstige[nmrs]?|verfestigte[nmrs]?) (?:\w+ )?altschnee(?!oberfläche)|"
     r"altschnee\w* (?:vereinzelt |leicht |noch )?(?:ausgelöst|anreissen|anbrechen|anrissen|brechen)|schwachschicht|schwimmschnee|oberflächenreif|"
     r"schwach verfestigt|oberflächennahe\w*,?(?: \w+){0,5} (?:schnee)?schicht|(?<!frischen und )(?:schwache|ältere|tiefere|tiefe|tieferliegende|bodennahe|mittlere|untere|störanfällige)[nr]? "
     r"(?:und \w+ )?(?:schnee)?schichten|schwache[nrms]? (?:\w+ )?(?:schneedecke|fundament|basis|schicht)|"
     r"(?:basis|fundament|unteren? teil|aufbau) (?:der|des) (?:schnee|alt)|kantig|bis (?:auf den|zum) boden|gesamte schneedecke|"
     r"ungünstig\w* (?:schnee(?:decken)?)?aufbau|schneedeckenaufbau|schneedecke ist (?:\w+ )?(?:schwach|ungünstig|störanfällig)"),
    ("wet_snow", r"nassschnee|nass(?:e[nr]?|-) (?:und \w+ )?(?:locker|lawine|rutsch|schneebrett)|nass- und|durchnäss|durchfeucht|feuchte[nr]? (?:und \w+ )?(?:locker|lawine|rutsch)"),
    ("gliding_snow", r"gleitschnee|gleit- und|schneegleiten|gleitende|grashäng|grasbewachs"),
]
RX = [(p, re.compile(k, re.I)) for p, k in WORDING]


def sentences(text):
    return [s for s in re.split(r"(?<=[.!?:]) (?=[A-ZÄÖÜ])", text) if s]


def from_text(sents):
    """Problems named in the sentences, in order of first mention."""
    found, pos = {}, 0
    for s in sents:
        wet = re.search(r"nass|feucht", s, re.I)
        for p, rx in RX:
            if wet and p == "persistent_weak_layers":  # wet snow running in or on old layers is the wet-snow problem
                continue
            m = rx.search(s)
            if m and p not in found:
                found[p] = pos + m.start()
        pos += len(s)
    return sorted(found, key=found.get)
