# anujmishra.dev

My personal site. Plain HTML and one CSS file. No JavaScript, no build step.

```
index.html          Home page
personal/index.html About me, languages, what I use
writing/index.html  List of essays
writing/*.html      One file per essay
writing/feed.xml    RSS feed
404.html            Not-found page
style.css           All the styles
resume.pdf          Resume (source in resume/resume.tex)
_redirects          Old URLs that moved (Netlify)
```

Run it locally with `python3 -m http.server`, then open http://localhost:8000.

To add an essay, copy a file in `writing/`, then add it to `writing/index.html` and `writing/feed.xml`.

The old version, with the dot background, Spotify and photos, is on the `dots` branch.
