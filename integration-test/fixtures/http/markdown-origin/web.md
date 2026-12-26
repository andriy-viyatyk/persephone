# Web document

<div style="color: red">styled</div>

<div style="background-image:url(file:///persephone-missing/a.png)">plain url</div>

<div style="background-image:\75rl(file:///persephone-missing/escaped.png)">escaped url</div>

<div style="--x:url(file:///persephone-missing/var.png); background-image:var(--x)">variable</div>

<picture><source srcset="file:///persephone-missing/c.png 1x, /image.png 1x"><img src="/image.png" alt="picture"></picture>

![w](/image.png?sig=a%2Bb%2F)

<img src="file:///persephone-missing/d.png" alt="raw">

[find](https://example.invalid/find?q=C%23%2Fa%2Bb)

[other](other.md)

```mermaid
flowchart LR
    Start --> Finish
```
