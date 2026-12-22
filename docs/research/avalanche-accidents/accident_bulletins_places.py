"""Place names used in the German bulletins, as sets of today's SLF warning regions (id prefixes, "CH-" left out).

The names are not defined officially and shifted a little over the years, so borders between neighbours are approximate.
applies(sentence, region) says whether a sentence of the bulletin is meant for a region.
"""
import re

# longest names first: a matched name is removed from the sentence before the shorter ones are tried
P = [
    (r"östlich\w* der reuss", "3 2211 2222 213"), (r"westlich\w* der reuss", "1 211 212 2212 2221"),
    (r"nördliche[nrs]? alpenkamm\w*(?: vom| zwischen)?", "111 122 123 1242 1243 1244 1245 1246 1247 2122 2212 221 222 311 3222 4114 4121 4211 4213 4243"),
    (r"zentrale[nrs]?,? und östliche[nrs]? (?:teil des )?alpennordhang\w*", "2 3"), (r"westliche[nrs]?,? und zentrale[nrs]? alpennordhang\w*", "1 2"),
    (r"westliche[nrs]? (?:teil des )?alpennordhang\w*", "1"), (r"zentrale[nrs]? (?:teil des )?alpennordhang\w*", "2"),
    (r"östliche[nrs]? (?:teil des )?alpennordhang\w*", "3"), (r"zentrale[nrs]? alpensüdhang\w*", "61 62 4232"),
    (r"alpennordhang\w*", "1 2 3"), (r"alpensüdhang\w*|alpensüdseite", "6 72 4232"), (r"voralpen\w*", "1111 112 121 1221 2111 2112 212 213 311 321 3221"),
    (r"waadtländer (?:und freiburger )?\w*alpen", "111 112"), (r"freiburger \w*alpen", "112"), (r"berner hochalpen", "123 1242 1243 1244 1245 1247 4213"),
    (r"östliche\w* berner (?:oberland|alpen)\w*", "123 124"), (r"westliche\w* berner (?:oberland|alpen)\w*", "122 121"),
    (r"berner (?:oberland|alpen|voralpen)\w*|haslital|grimsel\w*|jungfrau\w*", "12"), (r"gadmertal", "1246"),
    (r"urner,? (?:und |glarner ?)*\w*alpen", "22 311"), (r"glarner(?:land| (?:und \w+ )?\w*alpen)?", "311"), (r"alpstein\w*|appenzell\w*|toggenburg|sankt galler|st\. ?galler", "321 322"),
    (r"zentralschweiz\w*|innerschweiz", "2"), (r"nordostschweiz|ostschweiz", "3"), (r"chablais", "131 1113 1114"),
    (r"nördliche[nrs]? unterwallis|unterwallis nördlich", "131 4111 4114 4121"), (r"südliche[nrs]? unterwallis", "4111 4112 4113 4115 4116 412"),
    (r"nördliche[nrs]? oberwallis", "4211 4213 4214 4215 424"), (r"südliche[nrs]? oberwallis", "4212 422 423"),
    (r"nördliche[nrs]? wallis", "131 4114 4121 4211 4213 4214 4215 4241 4243"), (r"südliche[nrs]? wallis\w*", "4112 4113 4115 4116 4122 4123 4124 4125 4212 422 423"),
    (r"zentral(?:e[nrs]? |)wallis", "412 4114 4115 4116 4211 4212 4215"), (r"unterwallis\w*", "131 41"), (r"oberwallis\w*|oberwalliser", "42"),
    (r"visper ?täler\w*|vispertal\w*", "422"), (r"saas(?:er)?-?tal\w*|mattmark", "4221 4223 4225"), (r"mattertal|zermatt|monte rosa", "4221 4222 4224"),
    (r"südliche[nrs]? simplon\w*", "4232"), (r"simplon\w*", "423"), (r"lötschental|aletsch\w*", "4211 4213 4214"), (r"obergoms|goms|binntal", "424"),
    (r"grosse[nrs]? (?:st|sankt)\.? bernhard\w*", "4112 4113"), (r"val d.anniviers", "4124 4125"), (r"trient", "4111"),
    (r"wallis(?:er\w*)?(?: \w*alpen)?", "4 131"), (r"rhone\w*|rhône\w*", "4"),
    (r"südliche[nrs]? urseren\w*", "2224"), (r"nördliche[nrs]? urseren\w*", "2223"), (r"urseren\w*", "2223 2224"),
    (r"gotthard\w*", "2223 2224 6111 6112 4243 4244 5211 5212 1247 2221"), (r"bedretto\w*", "6111"), (r"leventina", "6112 6115"), (r"blenio\w*|lukmanier\w*", "6113 5215"),
    (r"nördliche[nrs]? tessin\w*|nordtessin", "6111 6112 6113 6114"), (r"mittlere[nrs]?,? und südliche[nrs]? tessin\w*", "6115 612 613"), (r"mittlere[nrs]? tessin\w*", "6115 612"),
    (r"südliche[nrs]? tessin\w*|südtessin|sotto ?ceneri|luganese|mendrisiotto", "613"), (r"tessin\w*|maggia\w*", "61"),
    (r"calanca\w*|misox\w*|moesano|san bernardino", "62"), (r"prättigau\w*", "5111 5112 5113"), (r"silvretta\w*", "5113 7122"), (r"samnaun\w*", "7121"),
    (r"(?:nördliche[nrs]? )?surselva|vorderrheintal", "5124 521"), (r"tujetsch|disentis|oberalp\w*", "5211 5212"), (r"davos\w*|landwassertal", "5123"), (r"schanfigg", "5122"),
    (r"nord- und mittelbünden|nord- sowie mittelbünden", "5"), (r"nördliche[nrs]? mittelbünden", "5123 5221 5231"), (r"südliche[nrs]? mittelbünden", "5222 5223 5232 5233 5234"),
    (r"nordbünden|nördliche[nrs]? (?:teil\w* )?graubünden\w*", "511 512 5211 5214"), (r"mittelbünden", "5123 5212 5215 5216 522 523"), (r"südbünden", "72 62 711"),
    (r"bündner südtäler\w*|südtäler\w*", "72 62"), (r"rheinwald|splügen\w*", "5223"), (r"avers|bivio|julier\w*|surses|oberhalbstein", "5232 5233 5234"), (r"albula\w*|bergün", "5231"),
    (r"oberengadin\w*", "711"), (r"unterengadin\w*", "712"), (r"engadin\w*", "71"), (r"bernina\w*", "7112 722"), (r"bergell\w*", "7211"), (r"puschlav\w*|poschiavo", "722"),
    (r"münstertal\w*|val müstair", "7231"), (r"inneralpine[nrs]? (?:gebiete|regionen|täler)[nr]?(?: des wallis| graubündens| von graubünden| und graubünden| wallis)*", "4112 4113 4115 4116 412 4212 422 423 5123 5212 5215 5216 522 523 71 7231"),
    (r"graubünden\w*|bünden\w*|bündner\w*", "5 7 62"), (r"liechtenstein\w*", "331"), (r"jura\w*", "8"),
    (r"(?:am |vom |dem |den |im )?(?:walliser |tessiner |bündner )?alpenhauptkamm\w*", "4112 4113 4116 4123 4125 4222 4223 4224 4225 423 4242 4244 6111 6112 6113 5212 5215 5216 5223 5233 5234 6211 711 72"),
    (r"(?:im|ganz im|äusserste[nr]?) westen\w*|westliche[nr]? (?:gebiete|regionen|landesteile|teile)\w*", "1 41"), (r"(?:im|ganz im) osten|östliche[nr]? (?:gebiete|regionen|landesteile|teile)\w*", "3 5 7"),
    (r"im norden|nördliche[nr]? (?:gebiete|regionen|landesteile|teile)\w*|föhngebiete\w*", "1 2 3 511 512"), (r"im süden|südliche[nr]? (?:gebiete|regionen|landesteile|teile)\w*", "6 72 422 423 7111 7112"),
]
P = [(re.compile(r"\b" + ("(?:%s)" % k), re.I), tuple(v.split())) for k, v in P]
REST_ALL = re.compile(r"\bübrige[nr]? (?:\w+ )?(?:gebiete|regionen)n?\b(?! (?:des|von|vom|im|am|graubündens|nordbündens|mittelbündens)\b)", re.I)
REST = re.compile(r"\b(?:den |in den |die )?übrige[nrs]?\b", re.I)
ALL = re.compile(r"\b(?:alle[nr]? (?:gebiete|regionen|andere)|(?:ganze[nrs]?|gesamte[nrs]?) (?:gebiet|schweizer|alpen)|schweizer alpen|überall|gebietsweise|verbreitet)\w*", re.I)


def places(text):
    """[(id prefixes)] of all place names in a text."""
    out = []
    for rx, ids in P:
        if rx.search(text):
            out.append(ids)
            text = rx.sub(" # ", text)
    return out


def has(ids, region):
    r = region.replace("CH-", "")
    return any(r.startswith(i) for i in ids)


def applies(sentence, region, before=()):
    """True / False / None (no place named). `before`: places named in earlier sentences, used for "in den übrigen Gebieten"."""
    s = re.sub(r"\([^)]*\)", " ", sentence)
    s = re.sub(r", (?:dies )?(?:insbesondere|vor allem|besonders|speziell) .*$", "", s)  # an emphasis at the end does not exclude the other places
    s, _, minus = s.partition(" ohne ")
    named = places(s)
    rest = REST.search(s)
    if REST_ALL.search(s):  # "in den übrigen Gebieten": everything not named before
        return any(has(p, region) for p in named) or not any(has(p, region) for p in before)
    if rest:
        own = any(has(p, region) for p in named) if named else True
        return own and not any(has(p, region) for p in before)
    if not named:
        return None
    if minus and any(has(p, region) for p in places(minus.split(",")[0] if len(minus) > 120 else minus)):
        return False
    return any(has(p, region) for p in named)
