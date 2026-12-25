# review-legacy fixtures

Real legacy A/B raw serial log pairs used as regression fixtures for the P0
review fixes (cmd echo, L1 normalization replay, closeout evidence markers).

- Source: WSL snapshot of the historical run `R20261222T121645Z-4092ef`,
  `logs/ab-final/{dma,psadc,tsen,i2c,rtc}/` (also available at
  `C:\Users\wuheng\AppData\Local\Temp\d21x-wsl-snap\ab-final` during the review).
- The 10 `.log` files are copied byte-for-byte (CRLF preserved). They contain
  `[hub HH:MM:SS] >>> <cmd>` send markers, full command echoes, board output and
  `aic />` prompts. No credentials or personal data are present.
- `probes.json` holds the 5 legacy probe registrations from the current plan
  (`R20261224T045538Z-ac2000`), plus the expected backward-compatible common
  echo marker (`cmd`) for each pair:

  | driver | a_cmd | b_cmd | `cmd` |
  | --- | --- | --- | --- |
  | dma | `test_dma_memcpy 4096` | `test_dma_native memcpy 4096` | `test_dma_` |
  | psadc | `test_psadc -n 3` | `test_psadc_native -n 3` | `test_psadc` |
  | tsen | `test_tsen -m 0 -s 0` | `test_tsen_native -m 0 -s 0` | `test_tsen` |
  | i2c | `i2c scan i2c3` | `test_i2c_native scan i2c3` | `scan i2c3` |
  | rtc | `test_alarm 5` | `test_alarm_native 5` | `test_alarm` |

These files are test inputs only: they prove the executor/gate contract can
chain the historical raw pairs through cases -> green-compare -> closeout. They
are **not** evidence that any new image passed on the board.
