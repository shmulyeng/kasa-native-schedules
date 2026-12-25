# Kasa Native Schedules for Home Assistant
Version 0.5.0 — Shared multi-device schedule templates

![Kasa Native Schedules icon](custom_components/kasa_schedule/brand/icon.png)

Manage schedules stored inside TP-Link Kasa switches and outlets. This is a companion integration to the built-in **TP-Link Smart Home** integration, not a replacement. It uses that integration's already authenticated python-kasa device connection (including newer encrypted connections when supported by the installed Home Assistant version). No additional cloud account or credentials are collected.

## Install from Home Assistant Marketplace

[![Open in Home Assistant Marketplace](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=shmulyeng&repository=kasa-native-schedules&category=integration)

On Home Assistant 2026.11 or later, go to **Settings → Marketplace → Add from link**. Paste `https://github.com/shmulyeng/kasa-native-schedules`, select Integration, and install. Connect your GitHub account if prompted. Then add **Kasa Native Schedules** under Settings → Devices & services.

## Manual installation
1. Add your switches and outlets to Home Assistant using **Settings → Devices & services → Add integration → TP-Link Smart Home**. Verify control works.
2. Back up Home Assistant before installing custom integrations.
3. Extract this archive. Copy its `custom_components/kasa_schedule` folder into your Home Assistant configuration directory, normally `/config/custom_components/kasa_schedule`. Retain all files including the translations folder. Do not copy over the built-in TP-Link integration.
4. Restart Home Assistant.
5. Go to **Settings → Devices & services → Add integration**, find **Kasa Native Schedules**, and add it once.
6. Open **Developer tools → Actions**, search for **Kasa Native Schedules: List TP-Link devices**. This returns the HA device IDs, names, models, IP addresses, and outlet numbers.
7. Run **List schedules** on one switch. Test a single disabled schedule before relying on this integration for unattended lighting.

No schedule is automatically created, enabled, or changed upon installation.

## Kasa Schedules sidebar

After installation or an update, restart Home Assistant Core and fully reload the frontend. The panel header shows its loaded version; v0.4.2 uses a versioned JavaScript URL and component name to avoid reusing an older component in an open browser session. If the version is missing or outdated, close and reopen the Companion app or test in a private browser tab. Open **Kasa Schedules** in the left sidebar (administrators only). The panel displays switches and individual outlets discovered by the loaded TP-Link Smart Home integration. It reads their schedules directly, with up to four simultaneous reads and per-device error handling.

- Devices grouped by Home Assistant floors and areas (rooms), ordered by floor level and room name. An outlet inherits its parent’s room if it has no own assignment; an unambiguous entity-level area can also be used. Unassigned devices have their own group.
- Search by device name, model, IP, room or floor, and filter devices by schedule status.
- See schedule names, prominent local times, full-width seven-column weekdays with single-letter labels, ON/OFF actions, fade and enabled/disabled status.
- Refresh individual devices or the full list; expand/collapse device cards.
- Create or edit fixed-time weekly and dated rules; enable, disable or delete existing rules.
- Inspect raw device rule data and capacity when the device reports it.
- Enable the entire legacy scheduler only after an explicit confirmation if it is disabled.

New UI-created schedules start disabled so they can be reviewed first. The panel never creates or changes rules automatically. If a device fails to answer, its card shows the error rather than displaying zero rules. Devices whose TP-Link integration has not loaded are not discoverable until that integration reconnects. The panel uses the existing kasa_schedule actions and verified device IDs; it does not poll on every Home Assistant state change.

The panel instantly restores the last successful schedule results from browser local storage,
scoped to the signed-in Home Assistant user and origin, for up to seven days. Each card
shows the last read time; results that are not current are marked cached. Refresh starts
in the background when entering the page and repeats every two minutes while the document
is visible. You can search, expand cards, create, edit, enable, disable or delete while
other devices or the list are refreshing. Only an active write locks its own device.
The panel ignores older in-flight read responses after a write. Failed reads retain
last-known schedules with an error. The cache is not a source of truth: all mutations
are sent to the device and verified by the existing backend. Clearing browser site data
removes saved results; no cache is uploaded or stored in the HA server.

## Actions

All actions accept `device_id` (the Home Assistant device registry ID, not the TP-Link device ID or entity name), except list_devices. Select a device using the UI. For strips with independently controllable sockets, select the individual outlet device; if the parent is selected, specify `outlet` (1 = first child, etc.). Run list_devices to check the IDs and order.

| Action | Description |
|---|---|
| kasa_schedule.list_devices | Show all loaded TP-Link devices and child outlets (not a claim that every listed device supports scheduling). |
| kasa_schedule.list | Read raw native rules, number of rules, and legacy global scheduler state when reported. |
| kasa_schedule.create | Store a scheduled on/off event. Returns the rule ID and read-back rule. |
| kasa_schedule.update | Modify selected fields by rule ID, retaining other fields. |
| kasa_schedule.enable | Enable one existing rule. |
| kasa_schedule.disable | Disable one existing rule. |
| kasa_schedule.delete | Delete one specific rule; all other rules remain. |
| kasa_schedule.next | Request next event if the firmware implements it. |
| kasa_schedule.set_scheduler | Toggle entire legacy scheduler; SMART variants are not standardized. |

Administrator access is required for interactive calls. Automations can run in the normal system context.

### List rules
Use Developer tools → Actions → YAML mode. Replace DEVICE_ID with the value returned by list_devices or selected by UI.
```yaml
action: kasa_schedule.list
data:
  device_id: DEVICE_ID
```
Read actions return a response. In scripts, supply a response_variable to capture it.

### Create a disabled test rule (Friday at 4 PM)
```yaml
action: kasa_schedule.create
data:
  device_id: DEVICE_ID
  name: Shabbos lights on
  time: "16:00:00"
  turn_on: true
  days: [fri]
  enabled: false
```
Check the Kasa app and List schedules afterwards. If intended, enable the rule using its returned ID.

Weekly day identifiers: sun, mon, tue, wed, thu, fri, sat. With neither days nor date supplied, create defaults to every day; enabled defaults to true. Only whole-minute fixed local times are accepted.

### Enable, update and delete
```yaml
action: kasa_schedule.enable
data:
  device_id: DEVICE_ID
  rule_id: RULE_ID
```
```yaml
action: kasa_schedule.update
data:
  device_id: DEVICE_ID
  rule_id: RULE_ID
  time: "16:30:00"
```
```yaml
action: kasa_schedule.delete
data:
  device_id: DEVICE_ID
  rule_id: RULE_ID
```
Use disable instead of enable to suspend a rule. On some SMART firmware the name field is not supported and is ignored on create. For a one-time event (firmware dependent), use date: "2027-01-01" instead of days. Test one-time rules on the actual hardware before use. Editing time converts a solar event to an ordinary fixed time; enabling/disabling without editing time preserves solar fields.

### Example script: load two Friday rules
```yaml
alias: Upload Friday lights
sequence:
  - action: kasa_schedule.create
    data:
      device_id: DEVICE_ID
      name: Friday on
      time: "16:00:00"
      turn_on: true
      days: [fri]
    response_variable: friday_on
  - action: kasa_schedule.create
    data:
      device_id: DEVICE_ID
      name: Friday off
      time: "23:00:00"
      turn_on: false
      days: [fri]
    response_variable: friday_off
  - action: kasa_schedule.list
    data:
      device_id: DEVICE_ID
    response_variable: current_rules
```
Do not run this example repeatedly without reconciling rule IDs: create always creates a new schedule. Save returned IDs and use update on subsequent runs. For zmanim-based schedules, compute the timestamp in the device's timezone, format it as HH:MM:00, and upload before Shabbos. This example is for manual native rules; the optional Jewish calendar templates described below calculate zmanim and program dated rules automatically.

### Global scheduler state
When the legacy list result has scheduler_enabled: 0, rules might not fire regardless of their individual enable status. After reviewing existing rules, explicitly enable the entire scheduler:
```yaml
action: kasa_schedule.set_scheduler
data:
  device_id: DEVICE_ID
  enabled: true
```
This can activate other enabled rules as well. It is intentionally not done automatically.

## Model support and verification
The integration is designed for switch, dimmer, and socket device classes supported by the built-in TP-Link integration. It uses the legacy IOT schedule commands or SMART schedule commands according to the connected device, and routes child queries to the individual outlet. There is no universal native schedule protocol across all Kasa hardware and firmware. No specific model is guaranteed beyond testing on your hardware.

- HS200 hardware 5.0 firmware 1.0.11: independently confirmed legacy local connectivity; native schedule write behavior is not physically tested by this project.
- Legacy HS/KS wall switches and HS/KP/EP plugs: legacy adapter; firmware dependent.
- Multi-socket outlets and strips such as HS300/KP400: individual outlets can be targeted; actual per-outlet schedule RPC support requires hardware testing. Parent-wide operations are intentionally rejected.
- Newer SMART/KLAP/AES models: separate adapter for get_schedule_rules/add_schedule_rule/edit_schedule_rule/remove_schedule_rules; feature and authentication dependent. Older SMART action formats are inferred from existing rules when available. An empty device whose firmware requires the older format may reject creation.
- Matter-only devices or models not connected successfully via the built-in TP-Link integration: unsupported.
- TPAP or other unsupported encrypted firmware: requires compatible python-kasa support in the installed Home Assistant integration first.
- Dimmer schedules: v0.3.0 adds per-rule fade duration (not global fade settings). HS220 and compatible legacy dimmers use `s_dimmer.transition_period` in milliseconds with the original ON/OFF action unchanged; older light-state rules with `s_light.transition_period` are also recognized; SMART firmware is offered fade only when existing native rules demonstrate a numeric `desired_states.transition_period` field. Both are beta; support varies by firmware. Existing brightness/preset fields are preserved; dedicated brightness editing is not included.
- Solar rules: existing solar rules can be listed and enabled/disabled with their original timing retained; no sunrise/sunset create selector is provided.
- Global enable and next-action support differ across models.
- Cameras, bulbs, hubs and non-switch products are out of scope.

The built-in integration's runtime_data and python-kasa query interface are not stable public extension APIs; a Home Assistant update can require an integration update.

### Native fade rate

For compatible dimmers, the editor shows **Fade rate** on new and existing rules,
from Instant through common second/minute durations. The card displays the stored
fade duration. Leaving the selector unchanged preserves the stored value.
In Developer Tools, use `fade_seconds` on create or update, e.g.:

```yaml
action: kasa_schedule.update
data:
  device_id: YOUR_DEVICE_ID
  rule_id: YOUR_RULE_ID
  fade_seconds: 60
```

The value is in seconds (0 = instant, maximum 3600; firmware may accept fewer options).
HS220-style `s_dimmer` schedules store Instant as 1000 ms rather than 0 ms;
v0.4.3 translates this value for both display and writes. Other native fade
formats retain their original duration mapping.
No Home Assistant automation is created. The integration checks the exact
stored fade value after writing. If the selector does not appear on SMART firmware,
create a faded schedule using the Kasa app and refresh; if it is still absent,
report the raw device rule, model, hardware and firmware versions.
The HS220 representation is confirmed by a user-supplied raw schedule (600000 ms = 10 minutes). The alternate legacy light-state representation is documented by an actual [python-kasa bulb fixture](https://github.com/python-kasa/python-kasa/blob/44bf98c8c2b5fc6f2b4681348f131aa7c3c816cf/tests/fixtures/iot/KL110B%28UN%29_1.0_1.8.11.json);
physical dimmer verification is still needed.

### Reliability and troubleshooting

In v0.2.1, legacy edits supply neutral missing write fields, and edit operations verify
the stored rule with bounded read-only retries. A failed write is shown on the device
card, including any firmware rejection or a mismatched enable state. No failed write
is automatically repeated, and the global scheduler is never enabled implicitly.
If a rule stays disabled, share the exact device-card error, model, firmware version,
and the affected rule from **Raw device rules** (redact identifying details).
Schedules are stored on the device. Home Assistant need not be running when the device executes them. Check the device clock, timezone and daylight saving handling. Following loss of electrical power, TP-Link devices may need network time synchronization before schedules function again. Device capacity is typically up to 32 schedules and can be lower on older firmware.

Write actions read the rules before and after writing; they do not overwrite the entire schedule list. If a request times out or read-back returns an error, list schedules before retrying: the device may have already committed the write. No automatic retry is performed by this integration; the underlying library may retry some legacy requests. Keep a record of existing rules first and test with a non-critical light. Do not expose unauthenticated legacy device ports to the internet.

Remove the add-on-style companion via Settings → Devices & services; delete only its custom_components/kasa_schedule directory and restart. Rules already written remain on the devices.

## Validation
```bash
python -m unittest discover -s tests -v
```
The included Python tests simulate both protocols, CRUD, pagination, date validation, global toggle, verifying read-back and preservation of solar/brightness fields. Run `node tests/test_panel_logic.mjs` for frontend data formatting, discovery, outlet targeting, failure handling and mocked write coverage. An optional full browser smoke test is included as `node tests/test_panel.cjs` (requires Playwright and an installed Chromium browser; set CHROMIUM_PATH if needed). Python syntax and all manifest/action/translation files were checked. Home Assistant Core, a working local Chromium binary and physical Kasa devices were not available in the development environment; the full browser test, integration loading and hardware behavior remain unvalidated. This is a beta, not a certified universal integration.

## References
- https://www.home-assistant.io/integrations/tplink/
- https://contributors.home-assistant.io/core/integrations/actions/
- https://github.com/home-assistant/core/tree/dev/homeassistant/components/tplink
- https://github.com/python-kasa/python-kasa
- https://github.com/softScheck/tplink-smartplug/blob/master/tplink-smarthome-commands.txt
- https://pkg.go.dev/github.com/cB-Sigma/tplink
- https://www.tp-link.com/us/support/faq/2463/

### Discovery errors and remote access

Remote access uses Home Assistant’s authenticated WebSocket connection, including Nabu Casa; switches are contacted only by the HA server. A failed TP-Link device query can make device metadata unavailable. v0.4.4 isolates those errors, keeps healthy devices visible, and reports partial discovery issues in the panel. Existing cached schedules are retained on partial discovery. For details, enable debug logging for the custom integration.

### Responsive panel

The dashboard uses a single column on narrow screens and automatically fits multiple device tiles on wider screens, based on available panel width. Devices remain sorted by floor and room, with room labels on desktop tiles and room headings on mobile. Click a floor heading to collapse or expand it; each browser remembers the preference per Home Assistant user. Floor collapse changes only the display, not schedule refresh or execution.


## Shared schedule templates (HassBuddy-style)

Use **New template** at the top of Kasa Schedules, or **Use shared schedule template** in the per-device Add schedule dialog. Choose multiple devices by floor and room, then select one action or two (On and Off). Each action has its own schedule type (weekly, dated or Jewish calendar), days, time/reference and fade rate. The calendar options are available when Jewish calendar scheduling is enabled. Standard weekly and dated rules use the civil calendar and remain native even when Home Assistant is offline. Calendar actions use the existing rolling Jewish-calendar programming engine.

The template stores its device assignments and action definitions together: editing it changes all selected devices, and removing a device removes only that template's rules on it. Standard and Hebrew actions both run independently, rather than automatically overriding each other. Conflicting shared native actions at the same time are rejected, as are conflicting calendar actions detected in the preview or when programming. Use the 14-day preview before saving. Other manual rules remain independent.

Fade applies only on devices whose native fade capability is detected; other devices use their own defaults. The editor and template card identify affected devices. Device writes are not transactional: a partially completed write is journaled and shown on the template. Inspect raw schedules before acknowledging and retrying an uncertain write. Existing independent rules and calendar templates are not migrated automatically. To copy a shared template to another device, add that device to the template or use Copy template. Remove a device from its shared templates before using device-level Delete all or Copy all.

## Jewish calendar schedules

Open **Settings → Devices & services → Kasa Native Schedules → gear icon**, or the panel’s **Calendar settings** shortcut, to enable or disable Jewish scheduling. Both save the same preferences. It defaults on when Jewish Calendar or YidCal is configured, and inherits the region and candle-lighting/havdalah offsets. When both are configured the built-in Jewish Calendar takes precedence. Without either integration it defaults off, but can be enabled using Home Assistant's location and the bundled hdate calendar library. Explicit settings override inherited defaults.

Use **+ Add schedule** on any device and choose **Jewish calendar**. Select any combination of Erev Shabbos, Erev Yom Tov, Shabbos, Yom Tov, or Regular weekday. Other day types (Motzei, Chol Hamoed, specific holiday) remain available in the expandable section. Select **Specific Jewish holiday** to open a grouped holiday dropdown with Israel/Diaspora-appropriate options; individual festival days can be selected separately where supported by the calendar. Multi-day observances such as Chanukah match all their days. Existing holiday selections are preserved when editing. Existing combined selections are migrated automatically. Choose civil weekdays, a fixed time or an offset relative to sunset/sunrise/candle lighting/havdalah/chatzos, and ON/OFF (optionally fade on compatible dimmers).

The planner classifies the actual local execution time after applying offsets. Jewish calendar schedules enter holy days at configured candle lighting, leave holy days at configured Havdalah, and otherwise advance the Hebrew date at sunset. A Friday at 11 PM matches Shabbos, not Erev Shabbos; select Friday (or all weekdays) to include it. Saturday at 11 PM after Havdalah matches Motzei Shabbos. Adjacent holy days remain continuous, using the calendar's candle-lighting time to transition between them. A Friday that is Yom Tov matches Yom Tov and Erev Shabbos before Shabbos candle lighting. A rule matching multiple selected categories runs only once. Equal actions at the same instant are deduplicated; contradictory actions are reported before programming the affected device. Motzei means the evening following the end of the uninterrupted holy-day block. Erev Yom Tov precedes the first day of a Yom Tov block. Calendar Regular weekday excludes Erev, Shabbos, Yom Tov, Motzei and Chol Hamoed. Ordinary native Weekly and One-time date schedules are unchanged and use the civil calendar.

**Erev Shabbos** starts at 12:00 a.m. local time on Friday and ends at Shabbos candle lighting. A Thursday evening does not match Erev Shabbos. Yom Tov can still overlap with Erev Shabbos on Friday.

**Upgrade note:** Review the upcoming preview and weekday selections before allowing a sync. Existing templates keep their IDs, actions, and selected days. Reconciliation updates only calendar-owned instances when safe.

The preview shows the next 14 days; previews do not change devices. Save a template, then use **Program devices** to reconcile dated one-time rules, or let the hourly automatic sync do it. A rolling 7-day programming horizon extends across consecutive holy days. The integration skips device writes during Shabbos/Yom Tov. Already programmed native rules can run without Home Assistant or internet access, provided the device clock and scheduler remain correct. Device clocks must use the same local timezone as the calendar. Check the programming status and actual stored rules before relying on the schedules. Device firmware support for dated rules and available slots varies; capacity is checked before programming, and native writes are not atomic.

Existing native rules are never silently replaced. Convert overlapping weekly rules into calendar templates to avoid them firing on excluded days. Only verified calendar-owned rules are removed during reconciliation. Uncertain writes block additional calendar programming until the admin inspects native rules; do not acknowledge a pending write without verifying the device. Disabling calendar options or deleting a template removes its managed rules at the next safe sync (use Program devices if automatic sync is off).

The device cards now list ordinary native rules and calendar templates together. Programmed instances remain inspectable in Raw device rules rather than appearing as duplicate rows. The upcoming calendar preview is expandable above the cards. When calendar scheduling is disabled, templates and calendar-based choices are hidden; any previously programmed managed rules remain visible and locked until safe cleanup. Existing native rules are not silently converted into templates.

## Copying and removing schedules

- **Copy to** on an individual native rule or Jewish calendar template copies only that schedule. **Copy to** on a device copies all its native rules and stored calendar templates (including disabled ones). Generated calendar-native instances are excluded. Choose another switch, plug or outlet in the searchable destination list. Copies are independent, retain enabled states, and append without replacing destination schedules. Existing duplicates are not removed. Calendar templates program at the next safe sync.
- Fixed times, one-time dates, weekdays, solar offsets, ON/OFF and supported fade durations are preserved. The native name may not be stored on SMART firmware. Unsupported custom actions, non-instant fades on incompatible destinations, or known insufficient capacity reject the entire copy before writing. Native firmware differences can still cause a partial operation; refresh and inspect the destination before retrying.
- **Delete all** on a device requires confirmation, removes all native rules and stored templates for only that device/outlet, and leaves the global scheduler unchanged. Calendar-managed deletion is blocked during Shabbos and Yom Tov. Partial failures are reported and templates are removed first to prevent regeneration.

## Action icons

Device and schedule cards now use icon-only buttons for refresh, add schedule, copy, delete, expand/collapse, edit, and enable/disable. Pause disables a schedule; play enables it. Tooltips and accessible labels identify every action. The header refresh and calendar settings also use icons. All destructive actions (native rule, calendar template, or all schedules) open explicit confirmation dialogs with Cancel as the initial focus. Confirmation buttons retain text to make their effect clear.
