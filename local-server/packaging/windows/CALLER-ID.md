# Caller ID (USB landline modem)

GTCT Sales can screen-pop when a landline rings. Your Conexant USB modem
(CX930xx) already receives Caller ID from Batelco when enabled on the line.

## Important

Only **one** Windows program can open the modem COM port.

If another system/software already shows Caller ID from this USB modem,
**close that program**, then start GTCT’s agent. Both cannot listen at once.

## Setup

After a normal Windows install, the modem agent starts automatically at logon
(and once at the end of setup). Plug in the Conexant USB modem, open Sales, and
incoming landline numbers should light the Caller button.

Config (created on first run):

`%LOCALAPPDATA%\GTCT\RestaurantPilot\caller-id.json`

Manual start / repair: Start Menu → **GTCT → Start Caller ID Modem**

### Force COM port / Bahrain GCI

Edit `caller-id.json`:

```json
{
  "comPort": "COM3",
  "posUrl": "http://127.0.0.1:8787",
  "baudRate": 115200,
  "countryCodes": ["B3", "B5", "98", "B4"]
}
```

Bahrain is often missing from Conexant’s default country table; the agent
tries nearby GCI codes (UAE / regional). Change `countryCodes` if needed.

### Test without a ring

```bat
powershell -NoProfile -ExecutionPolicy Bypass -File "...\caller-id-modem.ps1" -TestPost -Phone 3450414
```

Logs: `%LOCALAPPDATA%\GTCT\RestaurantPilot\logs\caller-id-modem.log`
