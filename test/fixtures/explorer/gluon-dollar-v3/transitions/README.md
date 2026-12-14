# gluon-dollar-v3 Explorer Transition Fixtures

All JSON payloads are raw, unedited UTF-8 responses from `https://api.ergoplatform.com/api/v1` compressed losslessly with `gzip` to keep fixture sizes compact under `~300 KB` per deployment.

## Files

- `reactor-boxes.json.gz`: raw `GET /boxes/byTokenId/1a337a8470e1f7cdf45e69dd55c23e7374f7c64e464141b2775d55cca79b0ded?offset=0&limit=100` (11 boxes: leading NFT mint box + 10 reactor boxes covering 9 transitions).
- `tx/<txId>.json.gz`: raw `GET /transactions/<txId>` for each of the 9 transitions.
- `oracle/<boxId>.json.gz`: raw `GET /boxes/<boxId>` for each oracle pool box referenced by a transition `dataInputs` entry (4 referenced boxes), plus the genesis covering oracle box, plus the immediate predecessor and successor of each in `GET /boxes/byTokenId/6a2b821b5727e85beb5e78b4efb9f0250d59cd48481d2ded2c23e91ba1d07c66` (12 oracle boxes total).
