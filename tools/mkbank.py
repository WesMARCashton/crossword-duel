import json, re, os
os.environ['NLTK_DATA']='/tmp/nltk'
from nltk.corpus import wordnet as wn
from wordfreq import zipf_frequency
BAD = set("""
fuck shit cunt bitch bastard whore slut nigger nigga faggot fag dyke kike spic chink gook wetback retard retarded tranny twat wank wanker cock dick prick pussy tits titty boob boobs dildo jizz cum semen porn porno rape rapist nazi hitler incest pedophile molest anal anus penis vagina scrotum testicle masturbate orgasm erection ejaculate sodomy sodomize buttocks arse arsehole asshole shithead douche skank hooker pimp coon darky honky cracker gypsy squaw redskin injun kraut jap wop dago mick paddy hymie heeb towelhead raghead negro mulatto halfbreed spastic cripple midget moron imbecile cretin heroin cocaine meth crack suicide genocide holocaust mons pee poop poo piss pubic pubes hamas hezbollah taliban isis jihad jihadi terrorist bomb bomber nipple breast breasts bra panties thong crotch groin butt bum booty fart turd urine feces vomit sex sexy sexual horny erotic nude naked strip stripper kinky fetish lust brothel harlot hussy tart wench floozy bimbo madam gigolo cuckold viagra condom pregnant abortion kill killer murder murderer slay stab shoot gun guns rifle pistol corpse dead death die dying grave coffin casket cremate funeral morgue drunk booze stoned weed joint opium junkie dope
""".split())
FLAG = re.compile(r'offensive|vulgar|obscene|derogatory|disparaging|slur|ethnic|taboo|sexual|genital|copulat|excre|feces|urin|racist|lewd|pubic|breast|terroris|militant|fundamentalis|prostitut|penis|vagina|anus|buttock|menstrua|semen|testic|kill|murder|corpse|disease|cancer|tumor|death|suicide|drug|narcotic', re.I)
def clean_def(d):
    d = d.split(';')[0].strip()
    d = re.sub(r'\s*\(.*?\)\s*', ' ', d).strip()
    words = d.split()
    if len(words) > 11: d = ' '.join(words[:10]).rstrip(',;') + '\u2026'
    return d[:1].upper() + d[1:]
def leaks(ans, clue, lemma):
    c = re.sub(r'[^a-z ]', ' ', clue.lower())
    parts = [p for p in re.split(r'[_\- ]', lemma.lower()) if len(p) >= 3]
    for p in parts + [ans.lower()]:
        stem = p[:max(4, len(p) - 2)]
        if len(stem) >= 3 and stem in c.replace(' ', '') and re.search(r'\b' + re.escape(stem), c): return True
    return False
bank = {}
for syn in wn.all_synsets():
    d = syn.definition()
    if FLAG.search(d): continue
    for lem in syn.lemmas():
        name = lem.name()
        ans = re.sub(r'[^A-Za-z]', '', name).upper()
        if not (3 <= len(ans) <= 15): continue
        if not re.fullmatch(r"[A-Za-z]+", name): continue  # single words only (phrases come from curated clues)
        if any(p.lower() in BAD for p in re.split(r'[_\- ]', name)): continue
        phrase = name.replace('_', ' ')
        z = zipf_frequency(phrase.lower(), 'en')
        if z < 2.6: continue
        clue = clean_def(d)
        if len(clue) < 6 or leaks(ans, clue, name): continue
        rank = (z, -len(syn.lemmas()) )
        cur = bank.get(ans)
        # first good sense wins; WordNet orders senses by frequency within a lemma, so prefer earlier synsets for same lemma
        if cur is None:
            pos = syn.pos()
            if name[0].isupper() and z < 3.2: continue  # obscure proper nouns
            bank[ans] = {'z': round(z, 2), 'clue': clue, 'pos': syn.pos(), 'lemma': name}
# prefer each lemma's most common sense: wn.synsets(lemma)[0]
for ans, v in list(bank.items()):
    try:
        low = v['lemma'].lower()
        # Most common sense first: WordNet's tagged-corpus counts per lemma
        cands = []
        for i, s in enumerate(wn.synsets(low)):
            for l in s.lemmas():
                if l.name().lower() == low:
                    cands.append((-(l.count() + (0.5 if l.name() == low else 0)), i, s))
        cands.sort(key=lambda t: (t[0], t[1]))
        # Inflected forms (NEEDS, EYES) with no common sense of their own get odd clues: drop them
        base = wn.morphy(low)
        if base and base != low and (not cands or cands[0][0] > -1):
            del bank[ans]; continue
        for _, _, s in cands[:6]:
            c = clean_def(s.definition())
            if not FLAG.search(s.definition()) and len(c) >= 6 and not leaks(ans, c, v['lemma']):
                v['clue'] = c; break
    except Exception: pass
json.dump(bank, open('/tmp/wt/wnbank.json', 'w'))
from collections import Counter
print(len(bank), sorted(Counter(len(k) for k in bank).items()))
import random
for k in random.sample(list(bank), 25): print(k, '|', bank[k]['z'], '|', bank[k]['clue'])
