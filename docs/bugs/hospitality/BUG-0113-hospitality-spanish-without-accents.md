# BUG-0113: Hospitality Spanish copy without accents

- Area: Hospitality
- Status: Fixed, watching
- Reported: 2026-11-29

## Seen

The Devices tab and the device link screen read "Codigo", "inicie sesion",
"Hosteleria", "la pestana Equipos", "Sin conexion" - in es-ES, on every linked
handheld. Found while rendering the screens in headless Chromium.

## Cause

Those strings in `dashboard/apps/hospitality/messages/es-ES/hospitality.json`
were written without accents (21 values).

## Changed

- Accents restored ("Código", "sesión", "Hostelería", "pestaña", "conexión",
  "¿Desvincular {name}?", ...).
- Test: `test/hospitality/model/spanish-accents.test.ts` fails on the plain spellings.
