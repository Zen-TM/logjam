# Maps you take away

Print a GeoPDF to carry on paper or on your phone, make a terrain file for QGIS or a GPS app, or sharpen an area with LiDAR. You make all of these on Logjam Web, by pressing the **+** button on the map. You can also [export your places, routes and tracks](#export-a-place-route-or-track).

## Print a GeoPDF

A GeoPDF is a PDF map that knows where it is on the ground, so a map app can show your position on it.

1. Press **+**, then **Make a map**, and leave **Format** on **GeoPDF**.
2. Pick the paper and scale. At 1:25,000, 1 cm on paper is 250 m on the ground.
3. Set the area with **Pick on the map** or **Type the coordinates**.
4. Choose the **Base layer** and anything to draw over it. OSM Cycle Topo can't be printed, because its provider doesn't allow it.
5. Press **Make it**. The PDF downloads.

**My places** is on to start with, so turn it off if others will see the printout and your places are secret. **Shared places** (ones friends shared with you) stay off unless you turn them on.

The PDF is made in your browser. The title and places never leave it, nothing is stored, and it costs no credits. You do need a connection, and if you print OSM Topo, a SIX Maps layer or NSW Base Map, that provider can see which ground you asked for.

If it's too big to make, try smaller paper or a smaller area.

## Bring a GeoPDF into Logjam GPS

Logjam GPS shows your position on a GeoPDF with no signal and no account. It takes ones from Logjam Web or other map makers.

Open **Saved**, press **Add**, then **Import a file**, and pick the PDF. You can also share a PDF into Logjam GPS from another app.

Importing takes a while, one GeoPDF at a time, and you can use other screens meanwhile. If you close Logjam GPS part way, resume it from **Saved**. The finished map is listed there under **GeoPDFs**, and you can show or hide them all with **GeoPDF maps** in the [map's overlays](maps.md#turn-on-overlays).

A PDF won't import if it's over 64 MB, encrypted, has no georeferencing, uses an unsupported projection, covers too much ground or won't fit on your phone. If Logjam GPS warns that a map may be out of position by so many metres, don't trust your dot on it any closer than that.

## Make a map for QGIS or a GPS app

These are terrain files only, built on Logjam's computers, and they use processing credits.

1. Press **+**, then **Make a map**.
2. Choose a **Format**:
   - **GeoTIFF**: heights, slope and hillshade as a .zip of rasters, for QGIS or ArcGIS.
   - **GeoPackage**: the same in one QGIS file, plus contours.
   - **MBTiles**: slope, hillshade and contours for Gaia, Locus or OruxMaps, over their own map. No heights.
3. Set the area, up to 100 km on a side.
4. Press **Make it**.

It arrives in your **Inbox**, and downloads by itself if the tab is still open. **Map files are deleted after 7 days.** Make it again if you need it back.

Sharpened areas inside the frame, yours or shared with you, are included at their finer detail. Terrain covers NSW only.

The data may be wrong or out of date. Don't rely on it in place of your own navigation, judgement or rescue planning.

## Sharpen an area

The statewide terrain comes from a 5 m elevation model. Sharpening redraws contours, slope and hillshade for one area from finer LiDAR (an aerial survey of the ground), and can map how thick the scrub is. It's private unless you share it with a friend.

### Order the LiDAR

You get it from a government service called ELVIS, which emails you a ZIP. Press **+**, then **Sharpen an area**, then **Haven't got one? Order LiDAR from ELVIS**.

1. **Draw the area** you want and **Download its shapefile**.
2. In ELVIS, choose **Order Data**, then **Load File**, give it the shapefile and press **Search**.
3. Select the 1 m or 2 m DEM, not the 5 m one. Take **Point Clouds** too if you want the scrub layer.
4. Under **Industry**, choose **Recreation**, enter your email and order.

### Send it to Logjam Web

1. In **Sharpen an area**, drop in the ZIP. Don't unzip it.
2. Name the area. Check the summary, which includes what it will cost in credits if Logjam can tell.
3. Tick **Vegetation (experimental)** if you want scrub density and your ZIP has point clouds. It takes longer.
4. Press **Make it**, and keep the window open until the upload finishes.

After that you can close it. You'll hear in your **Inbox** when it's done.

It can be refused if you're out of storage or credits, the ZIP is too big, or there's nothing to sharpen (no LiDAR survey there, or the terrain is already at 1 m). A very large area may be made without the vegetation layer, and a note tells you.

### Use it

Turn on terrain layers as usual and the sharper version draws inside your area. Heights for points and lines use it too.

On Logjam Web, open the layers button (stacked squares, top right), then **Terrain**, then **Sharpened areas**. The **⋮** menu on each one lets you make a map of it, share it, or delete it. Deleting removes it for your friends too, though map files already made stay until they expire. See [Sharing](sharing.md).

On Logjam GPS, open **Saved** and filter to **Sharpened areas**. Under **Available to download**, press the cloud button to put one on your phone before you lose signal. Saving an [offline map](offline.md#save-an-offline-map) also saves the sharpened areas inside it. To have new ones download by themselves, turn on **Sharpened areas** under **Fetch automatically** in **Settings**, then **Offline and storage**.

## Export a place, route or track

The **⋮** menus below save a copy as a file. Logjam GPS asks which folder to put it in.

**Places** export as GPX, KML, GeoJSON or CSV, including places shared with you. On Logjam Web, press **⋮** on a place, then **Export…**. For several of your own, press the icon on the left of a row in **Places**, pick the others, then press **Export**. On Logjam GPS, press **⋮** on a place, then **Export…**.

The file has each place's position, names, notes, sources and attributes. Photos, routes, trips and anything listed under **Doesn't fit this type** aren't in it.

**Routes and tracks** are under **Ways** on Logjam Web, which includes the files on your places, and under **Saved** on Logjam GPS. Press **⋮** on one.

| What it is | Logjam Web | Logjam GPS |
| --- | --- | --- |
| A route you drew | **Export as GPX** or **Export as KML** | The same |
| A recorded track | **Download** (GPX, with times) | **Export as GPX** or **Export as KML**, with times |
| A file you imported | **Download**, the original file | **Export original** or **Export as GeoJSON** |

You can't download someone else's imported file or track from Logjam Web.

For one file of your places, trips and shares, press **Download my data** on Logjam Web's **Account** page. It's JSON, and photos and videos aren't in it.

## Credits and storage

Sharpening and GeoTIFF, GeoPackage and MBTiles maps use **Processing credits this month**. One credit is a minute of one processor, and the count resets monthly. A map file's cost is only known after it has run.

Sharpened areas count towards your **Storage**. Both totals are on Logjam Web's **Account** page. There's also a monthly download limit, and Logjam warns you as you get close.

Logjam emails you when a job finishes or fails. To stop that, go to **Settings**, then **Notifications**, and turn off **LiDAR maps** or **Print and GIS maps**.
