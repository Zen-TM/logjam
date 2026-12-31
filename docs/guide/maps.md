# The map

The map's buttons are icons. The layers button (stacked squares) changes what's drawn, and the **+** button starts things like measuring or drawing a route.

Logjam's own terrain and public layers cover New South Wales.

## Choose a map

Press the layers button: top right on Logjam Web, in the column of round buttons on Logjam GPS. The **Map** tab picks what's underneath everything.

| Map | What it is | Works with no signal on Logjam GPS |
| --- | --- | --- |
| **OSM Vector** | OpenStreetMap roads, tracks and names. In NSW you start on this one. | Yes, if saved |
| **OSM Topo** | Topographic, with contours | No |
| **OSM Cycle Topo** | Topographic, for cycling | No |
| **SIX Maps Topo** | The NSW topographic map | Yes, if saved |
| **NSW Base Map** | NSW roads and place names | Yes, if saved |
| **SIX Maps Imagery** | Aerial photos of NSW | Yes, if saved |

Outside NSW you get OSM Topo and OSM Cycle Topo. If a map's provider stops responding, Logjam can switch to a different one until it's back. For offline maps, see [Logjam GPS in the field](offline.md).

## Show the shape of the ground

The **Terrain** tab has:

- **Contours**: a line every 10 m of height. They appear once you've zoomed in a bit.
- **Hillshade**: shading that makes ridges and gullies stand out.
- **Slope**: colours by steepness. Around 30° is a steep scramble, 45° or more is a cliff. It's off until you turn it on. To change the angles and colours, open **Slope bands** (the arrow on the **Slope** row on Logjam Web, the row under the switch on Logjam GPS).
- **Vegetation**: how thick the scrub is. It only shows up if one of your [sharpened areas](exports.md#sharpen-an-area) has it.

The statewide layers come from a 5 m elevation model, so they can miss small cliffs. A greyed-out switch says why: the map already prints its own contours, say, or you're offline and haven't saved that layer.

For a tilted 3D view on Logjam Web, press the mountain button on the right of the map.

## Turn on overlays

The **Overlays** tab has your **Places** and **Ways** (every line you've drawn, imported or recorded), plus the layers below. Where there's a **?** beside one, it shows the colour key and where the data falls short.

- **Land tenure** shows who holds the land, not whether you may walk on it. Some private land can show wrongly, and roads and waterways are poorly mapped around Sydney and Wollongong.
- **Fire history** shows how long since the ground burnt, up to 10 years. It only has fires National Parks mapped, so uncoloured ground may still have burnt.
- **Coverage** hatches where your carrier predicts no mobile reception. Pick your carrier first. It's a prediction, and it's most often wrong in valleys and canyons.
- **River gauges** puts WaterNSW gauges on the map.
- **MGA grid** draws grid lines.

You can also hide only some kinds: press the arrow beside **Places** or **Ways** on Logjam Web, or the row itself on Logjam GPS. Under **Places** are your place types, **Shared with me** and the [points on your places](places.md#points-on-a-place). Under **Ways** are your routes, the routes on your places, imported ways and tracks. Logjam GPS also has **Trip routes** (route files attached to trips), and there **Place routes** and **Trip routes** start off. **GeoPDF maps** shows the [GeoPDFs you imported](exports.md#bring-a-geopdf-into-logjam-gps).

## Search

On Logjam Web, type in the box over the map (or press **/**). On Logjam GPS, press the magnifying glass. You can search for your places, river gauges, and creeks, peaks and towns in NSW, or type a coordinate:

- latitude and longitude
- a full grid reference, such as MGA 56 250899 6266450
- a short one, as read off a paper map, starting GR or MGA (GR 441 103). It's read as the match nearest the middle of your map, so look at the right area first.

The **Search locations for** row at the bottom asks OpenStreetMap's public search. Only if you press it, what you typed and the rough region your map shows go to OpenStreetMap.

Logjam GPS searches your own things with no signal. Place names work offline too once you've saved your first offline map.

## Ask what's at a point

Click a spot on Logjam Web, or tap it on Logjam GPS. **This point** shows coordinates and a grid reference (press to copy), elevation, slope, land tenure and more. Distance and bearing from you appear only if your device already has your position.

**Options** lets you draw or measure from there, add a place, or check the weather. Logjam GPS can also **Navigate to this point** or **Drop a marker here**.

Shortcuts: right-click on Logjam Web, or press and hold on Logjam GPS.

## Measure a distance

1. Press **+**, then **Measure distance**.
2. Click or tap along the line you want.
3. Read the distance. Ascent and descent follow once the terrain loads.

The curved arrow undoes your last change and the bin clears every point. Close with **×**. Nothing is saved.

## Draw a route

Press **+**, then **Draw a route**, and click or tap to add points. Drag a point to move it. To remove one, click it on Logjam Web. On Logjam GPS, tap it, then press the bin that appears beside it. Press **Save** when you're done. It lands in **Ways** on Logjam Web and **Saved** on Logjam GPS.

You get straight lines to start with. To have the line follow the ground, change **Snap to** (on Logjam GPS, the **Snap: Nothing** button) to **Trails**, **Creeks** or **Both**. It works for measuring too. Zoom in for tighter snapping, and check the result: it follows OpenStreetMap, which may not match the creek or pad on the ground. With no signal, Logjam GPS can only snap inside a saved OSM Vector map.

A line can have up to 1000 points.

## Your ways

Some recordings have dotted stretches. That's where the phone moved at least 100 m and recorded nothing for 3 minutes or more, often in a slot with no sky. The dots are a straight join, not where you walked.

On Logjam Web, the **Ways** page lists your lines. Open one to change its **Colour**, recordings included. To delete several, press the icon on the left of a row, pick the others, then press **Delete**. The confirmation says which places will lose their route.

## Check the weather

Open the **Weather** tab under the layers button and turn on **Show weather**. Choose rain, temperature, wind, gusts or rain totals, then drag the bar on the map through time.

It's a forecast model in squares about 9 km across, so it shows big systems and can miss a storm over one catchment. Past rain is the model's estimate, not a measurement. The bar says how old the forecast is.

### Forecast for one spot

Press the spot on the map, then **Options**, then **Show the weather here**. A place's page has the same row. You get the next 24 hours, the next 7 days and the past week's rain.

Past rain comes from up to three WaterNSW rain gauges within 15 km. Days marked **Model** are estimates, and with no gauge nearby they all are.

Your device asks Open-Meteo directly, only when you press it, for a square about 10 km across plus the spot's height. Your exact spot isn't sent. Logjam GPS keeps the last forecast for each spot for when you're out of signal. Logjam Web doesn't.

## Check a river gauge

Turn on **River gauges** and press a gauge for its latest level and flow and the last week's graph. Readings aren't live, so check how old they are. Logjam never says whether a river is safe.

Gauge data is © State of New South Wales through WaterNSW.
