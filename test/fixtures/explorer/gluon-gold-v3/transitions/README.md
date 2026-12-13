# gluon-gold-v3 Explorer Transition Fixtures

All JSON payloads are raw, unedited UTF-8 responses from `https://api.ergoplatform.com/api/v1` compressed losslessly with `gzip` to keep fixture sizes compact under `~300 KB` per deployment.

## Files

- `reactor-boxes.json.gz`: raw `GET /boxes/byTokenId/1f33f3691ad443a3a76a1dc9def80c4a1dc52d3123378fce19fe00e70c263c44?offset=0&limit=100` (11 boxes: leading NFT mint box + 10 reactor boxes covering 9 transitions).
- `tx/<txId>.json.gz`: raw `GET /transactions/<txId>` for each of the 9 transitions.
- `oracle/<boxId>.json.gz`: raw `GET /boxes/<boxId>` for each oracle pool box referenced by a transition `dataInputs` entry (3 referenced boxes), plus the genesis covering oracle box, plus the immediate predecessor and successor of each in `GET /boxes/byTokenId/3c45f29a5165b030fdb5eaf5d81f8108f9d8f507b31487dd51f4ae08fe07cf4a` (10 oracle boxes total).
