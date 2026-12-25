"""Make a dictionary definition read more like a crossword clue: short, no leading article, no trailing ellipsis."""
import re
CUTS = [', ', ' that ', ' which ', ' who ', ' used ', ' especially ', ' usually ', ' typically ', ' often ', ' as in ', ' such as ', ' in which ', ' by which ', ' having ', ' consisting ']
def tighten(c):
    c = c.replace('\u2026', '').strip().rstrip('.,;:')
    c = re.sub(r'^(An?|The)\s+', '', c)
    stop = {'of','for','in','on','to','with','and','the','a','an','by','from','at','or','as','into','than','its','their','his','her','is','are','be'}
    for cut in CUTS:
        i = c.find(cut)
        if i > 0 and len(c[:i].split()) >= 2 and c[:i].split()[-1].lower() not in stop:
            c = c[:i]
    w = c.split()
    if len(w) > 8:
        # end on a word that can finish a phrase
        k = 8
        while k > 3 and w[k-1].lower() in stop: k -= 1
        c = ' '.join(w[:k])
    c = c.rstrip(',;:- ')
    return c[:1].upper() + c[1:]
