# Caller ID (USB landline modem)

GTCT Sales pops the caller's number and saved customer when the landline rings.
Works with a USB voice/fax modem (Conexant CX930xx) on the shop's phone line.

## How it runs

- The listener starts **automatically and hidden** with GTCT Restaurant Pilot.
  No PowerShell / CMD window has to stay open.
- Only one copy runs. If the listener stops, GTCT restarts it.
- Only one program can use the modem's COM port: close any other caller ID
  software (for example Invo) on this PC.

## First setup on a new line

1. Plug the phone line into the modem's LINE socket and the modem's USB into the PC.
2. Open GTCT. Shop Settings -> **Phone country code** (Bahrain 973).
3. Call the shop a few times from a mobile and let it ring 4-5 times each.
   The listener tries one caller ID format per call until the number appears,
   then remembers it (`confirmedGci` in caller-id.json) and keeps it.
4. Shop Settings -> **Caller ID device** shows the status and the live log.

Start Menu -> **GTCT -> Caller ID status** shows the same log in a window
(closing that window does not stop caller ID).

## Files

- `%LOCALAPPDATA%\GTCT\RestaurantPilot\caller-id.json` (COM port, formats tried, confirmed format)
- `%LOCALAPPDATA%\GTCT\RestaurantPilot\logs\caller-id-modem.log`
- `%LOCALAPPDATA%\GTCT\RestaurantPilot\caller-id-status.txt`

To force a format, set `"confirmedGci": "B4"` (for example) in caller-id.json and
restart caller ID from Shop Settings. Delete the value to search again.

### Test without a ring

```bat
powershell -NoProfile -ExecutionPolicy Bypass -File "...\caller-id-modem.ps1" -TestPost -Phone 33450414
```
