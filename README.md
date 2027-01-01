# Terraining - Heightmap Generator

[![Release](https://img.shields.io/github/v/release/nonta1234/terraining-heightmap-generator)](https://github.com/nonta1234/terraining-heightmap-generator/releases)
[![License](https://img.shields.io/github/license/nonta1234/terraining-heightmap-generator)](./LICENSE)
[![CodeFactor](https://www.codefactor.io/repository/github/nonta1234/terraining-heightmap-generator/badge)](https://www.codefactor.io/repository/github/nonta1234/terraining-heightmap-generator)
[![Made with Nuxt](https://img.shields.io/badge/Nuxt_4-%2318181B?logo=nuxt.js)](https://nuxt.com)

**An online heightmap generator for Cities: Skylines, Unity, and Unreal Engine.**  
**<https://terraining.ateliernonta.com>**

<br>

> [!WARNING]
> #### API keys are optional
>
> - Without a key, the terrain, the water and the seafloor come from Mapterhorn, OpenFreeMap and Mapzen, and map images are drawn from OpenFreeMap.
> - A MapTiler API key adds MapTiler as a source and MapTiler map images, and the place search then uses MapTiler.
> - A Mapbox access token adds Mapbox as the terrain source and Mapbox map images.
> - The keys stay in your browser and are never written to exported files.
>
> #### Hourly limit without a key
>
> - OpenFreeMap is an open data project. Downloads that use it (the water of heightmaps and OpenFreeMap map images) may take up to 6,000 tiles an hour, counted in your browser across all tabs. Previews are not counted.
> - A download over the limit is refused with the time to wait. With a key, choose MapTiler for the water, or MapTiler or Mapbox for map images.
>
> #### Migration to Ver.3
>
> - Ver.3 is a full rewrite. Settings from Ver.2 are read once on the first start.
> - Ver.2 settings files can also be read with **Import** on the Settings tab (the area, the depth points and the water values).

<br>

---

## Features

- Fetches real terrain for any area, at any rotation, with geodesically correct distances
- Works without an API key (Mapterhorn, OpenFreeMap, Mapzen); MapTiler and Mapbox can be added with a key
- 2D and 3D preview with grayscale, hypsometric or realistic colors, the water surface and elevation contours
- Realistic colors with forest, rock, snow, shadows and sky, and with deserts, wetlands and glaciers from real land cover data (ESA WorldCover)
- Your own images for the grass, rock, beaches and deserts of the realistic colors
- A fixed-order pipeline of terrain stages, applied to the preview in real time&#8202;: Blur / Sharpen, Noise, Erosion, Seabed & Depth, Water Area Slope
- Upsampling (generated detail) where the terrain data is coarser than the output
- Presets for Cities: Skylines 1 & 2, Citystate Metropolis, Transport Fever 3, Unity, Unreal Engine, and Custom&#8202;:
  + Cities: Skylines 1&#8202;: 8.64&#8202;km to 69.12&#8202;km
  + Cities: Skylines 2&#8202;: 28.672&#8202;km to 229.376&#8202;km
  + Citystate Metropolis&#8202;: 8.192&#8202;km, 1&#8202;m per pixel
  + Transport Fever 3&#8202;: the map sizes and ratios of the game, 4&#8202;m per pixel
  + Unity, Unreal Engine and Custom&#8202;: 0.5&#8202;km to 100&#8202;km
  + Custom can also be a rectangle, up to 8:1
- Downloads&#8202;:
  * Heightmap in RAW (16-bit big-endian) or 16-bit grayscale PNG
  * For Cities: Skylines 2, both the playable map and the world map
  * Map images (OpenFreeMap, Mapbox or MapTiler)
  * OSM data (roads and railways)
- A history of the last 20 previews, to compare places and go back to one
- Project files to save and restore every setting

## How to

1. **Map tab**&#8202;: Choose a preset, then move, resize and rotate the frame on the map. Press **Preview** to fetch the terrain.
1. **Modify tab**&#8202;: Turn the pipeline stages on or off and adjust them while watching the preview.
1. **Download tab**&#8202;: Set the height conversion and download the heightmap, a map image or OSM data.

> [!NOTE]
> No terrain is fetched until you press Preview. Modify and Download always use the area of the last Preview. A lamp on the Map tab shows that the area, the sources or the Preview settings have changed since the last Preview.

## Header

- **Search place**&#8202;: Jump to a place by name&#8202;: a town, a mountain, a lake or a sight. Type it and press Enter. Searches with Mapbox, or with MapTiler when its key is set.
- **Coordinates**&#8202;: The longitude, latitude and rotation of the area center, and the map zoom. You can type them directly. After a Preview, the fetched center, rotation and the lowest and highest final heights are shown.
- **Tabs**&#8202;: The icons on the right open the tabs&#8202;: Map, Modify, Download, History and Settings. Point at one to see its name.
- **Help**&#8202;: Opens this page.

### Links to a place

The link button next to the coordinates copies a link to the place they show. You can also write one yourself&#8202;: `loc` is the longitude, latitude and rotation (degrees), joined by underscores.

```
https://terraining.ateliernonta.com/?loc=139.15_35.28_30
```

Without a rotation it is 0. Whatever is not in the URL stays as you last had it, such as the preset, the size and the sources. Nothing is fetched until you press Preview. `loc` is taken out of the address bar once it is applied, so reloading the page keeps your later changes.

## Map tab

### Area

- **Preset**&#8202;: Cities: Skylines (CS1), Cities: Skylines II (CS2), Citystate Metropolis (CSM), Transport Fever 3 (TF3), Unity, Unreal Engine (UE) or Custom. The status bar, the history and this page use the short names. Sets the size and resolution for the game, and the elevation scale and base level on the Download tab. CSM and TF3 read PNG only, so they also set the format to PNG.
- **Map size & Ratio**&#8202;: TF3 only. As in the game, from Tiny to Gigantomaniac and 1:1 to 1:5. Tiny, Huge, Megalomaniac and Gigantomaniac are experimental in the game and must be enabled in its `settings.lua`.
- **World size**&#8202;: The side of the area in km. For CS1 and CS2, the size includes the unplayable area. TF3 and Custom have a width (w) and a height (h); changing one changes the other, as the resolution sets the shape.
- **World Partition & Cells**&#8202;: For UE5 World Partition. The resolution follows the cells.
- **Resolution**&#8202;: The heightmap resolution. Fixed for CS1 (1081&#8202;px), CS2 (4096&#8202;px) and CSM (8193&#8202;px), and set by the map size and ratio for TF3. Custom takes any width (w) and height (h) from 16 to 8193&#8202;px, up to a ratio of 8:1. The pixels are always square.
- **Aspect ratio**&#8202;: Custom only. The resulting shape of the area.
- **Sampling**&#8202;: Custom only. **Vertex** (pixels on the grid corners, like CS1, CSM, TF3, Unity and UE) or **Cell center** (pixels in the middle of the cells, like CS2).
- **Distance per pixel**&#8202;: The resulting meters per pixel. For CS2, the playable map's is shown in parentheses.

### Land

- **Terrain source**&#8202;: Where the heights come from&#8202;: **Mapterhorn** (no key; finer in some regions), **MapTiler** or **Mapbox** (with their keys). Mapterhorn rounds its heights (to 0.5&#8202;m at zoom 12), which leaves terraces on level ground; they are smoothed within that rounding, and relief is not touched.
- **Fetch zoom**&#8202;: The zoom of the terrain tiles. **Auto** takes the zoom the output needs (Target), or the source's highest zoom where that is lower. **−1** to **−3** fetch that many zooms lower on purpose&#8202;: use them when a grid pattern or steps show, as such tiles are coarse data, only stretched.
- **Upsampling**&#8202;: **Off**, **x2**, **x4** or **x8**. Generates detail from the fetched zoom up, x2 per zoom, also beyond the source's highest zoom. The detail is plausible, not measured. The line below shows the zooms of the download, and the target as a fraction (it depends on the size, the resolution and the latitude)&#8202;: short of the target, the rest is interpolated; past it, the terrain is oversampled and shrunk back (one zoom at most). Mapterhorn has higher zooms in some regions; a Preview may find that a place has less than its region. The preview itself may stop at a lower zoom, as its resolution needs (see the status bar).
- **Interpolation**&#8202;: How heights between the source's pixels are found. It matters most where the source is coarser than the output.
  - **Bilinear**&#8202;: Never overshoots, but can show creases along the source's pixels.
  - **Bicubic** (default)&#8202;: Smooth, and softens the terrain very slightly.
  - **Bicubic (sharp)**&#8202;: Passes through the source's heights. Crisper, with a little overshoot next to cliffs.
  - **Lanczos**&#8202;: The crispest, but can ripple on steep slopes and next to cliffs and banks.

### Water

- **Water source**&#8202;: Where the oceans, lakes and rivers come from&#8202;: **OpenFreeMap** (no key) or **MapTiler**. Both use the same OpenStreetMap data.
- **Water detail**&#8202;: How fine the water tiles are&#8202;: **Low**, **Mid** (default) or **High**. Higher keeps more small water and narrow channels and follows the shorelines more closely, but fetches more tiles. **Mid** is one zoom above **Low**; **High** goes as far up as it can (zoom 14 at most). Both stop at about 250 tiles per map, so a large area may get the same zoom from two settings. The line below shows the zoom of the download.
- **Bathymetry**&#8202;: The measured seafloor for the ocean instead of a fixed depth&#8202;: **None**, **Mapzen** (no key) or **MapTiler** (finer in places). The data is coarse near the shore, so the **Ocean** depth on the Modify tab sets a minimum (Seabed & Depth).

### Map controls

- **To grid position**&#8202;: Move the map back to the area.
- **Reset grid direction**&#8202;: Turn the area back to north.
- **Style**&#8202;: Change the map style.
- **Hillshade**&#8202;: Show the hillshade.

## Modify tab

Each stage is applied in a fixed order. All distances, widths and radii are in meters, so the preview and the download give the same result.

### Blur / Sharpen

- **Blur**&#8202;: Smooths the terrain below the height limit. Full strength from height limit − height fade and lower, none at the limit and higher. Use it to soften noisy lowlands. **Slope limit** makes it work only on slopes up to the limit (100% = all land). A low limit smooths plains, valley floors and plateaus, while hills, cliffs and the water keep their shape. For clean ground to build on, try 10% with a radius of 200 m, and a height limit above the land you want to smooth.
- **Sharpen**&#8202;: Brings out detail above the height limit. None at the limit and lower, full strength from height limit + height fade and higher. Use it to give mountains crisper ridges. **Slope limit** makes it work only on slopes from the limit on (0% = all land).
- Parameters&#8202;: Amount (%), Radius, Height limit (m), Height fade, Slope limit (%).

### Noise

Adds fractal noise.

- **Amplitude**&#8202;: The largest height added.
- **Scale & Octaves**&#8202;: The size of the largest bumps; each octave adds finer ones.
- **Seed**&#8202;: Another seed gives another pattern.
- **Height limit, Height fade, Slope limit & Slope fade**&#8202;: Limit the noise to high or steep ground.
- **Shore fade**&#8202;: Keep the noise away from the water.

### Erosion

Computed in the background. After changing an earlier stage, press **Update**.

- **Hydraulic**&#8202;: Simulated raindrops carve valleys and carry sediment downhill.
  * Rain&#8202;: Drops per area.
  * Max travel&#8202;: How far a drop runs.
  * Brush&#8202;: The width it erodes.
  * Strength & Carry&#8202;: How fast it erodes and how much it can carry.
- **Thermal**&#8202;: Slopes steeper than the **Talus angle** crumble until they settle. Only steepness that is not in the source data collapses, so real cliffs stay.

### Seabed & Depth

- **Depth**&#8202;: How deep the water is, for the **Ocean** and for **Fresh water** (lakes and rivers). The sea level is 0&#8202;m, or the level in the terrain data where the sea lies lower (the Caspian Sea).
  * With a Bathymetry source, the ocean takes the measured seafloor, and **Ocean (minimum)** is its least depth&#8202;: shallower seafloor is lowered to it, as the coarse data often comes up to 0&#8202;m near the shore.
  * In shallow seas, lower the value (5 to 10&#8202;m, for example) to keep more of the measured seafloor. 0 uses the data as it is.
- **Raise land**&#8202;: Lifts all the land while the water stays where it is, from nothing at the shoreline to the full height at the **Land** width (Water Area Slope).
- **Seabed detail**&#8202;: The measured seafloor is coarse and looks blurred when enlarged. **Gullies** carves gullies down its slopes, **Noise** adds bumps. A correction for the coarse data, not measured detail. Needs a Bathymetry source.
- **Area depth correction**&#8202;: Makes parts of the water deeper with points on the 2D preview. Each point adds 0 to 100&#8202;m, spread smoothly between the points. **Contours** show the correction every 10&#8202;m.
  * Double-click to add a point, drag to move, right-click or Delete to delete.
  * Shift+click or Shift+drag selects several points; the depth then sets them all.
  * The 4 corners always stay.
  * Off with a Bathymetry source. Set Bathymetry to None and preview again to use it.

### Water Area Slope

- **Shore profile**&#8202;: The shape of the slope at the shoreline, for the ocean and fresh water separately.
  * Slope width&#8202;: Down into the water over the **Water** width, and up onto the land over the **Land** width.
  * In rivers and lakes too narrow for the **Water** width, the slope gets narrower, so that at least half of the fresh water depth is reached in the middle. A river narrower than a pixel is made shallower, but not less than half.
  * Where a river flows into the sea, the slope of the ocean starts at the bed of the river, and goes down from there.
  * Along rivers and lakes, the land may be adjusted over 2 pixels or more, even with a smaller **Land** width, so that the shoreline looks natural. A **Land** width of 0 turns this off.
  * Where the heightmap has to make a river wider than it is, a levee right beside it is moved just outside the water, so that it is not lost. A **Land** width of 0, or of more than 4 pixels, turns this off.
  * Drag the curve's points, or pick a preset (Linear, Sine, Cubic, Quint, Concave, Convex).
- **Thin water channels**&#8202;: Rivers narrower than about two samples break up or vanish at the resolution. This carves a channel along them, shallower where the river is narrower than a pixel. On by default.
- **Water lines**&#8202;: Carves channels along the waterway lines (streams and rivers drawn as lines, without an area) with the **Line width**.

> [!TIP]
> #### Narrow rivers (advanced)
>
> A heightmap has one height per pixel, so a river only a few pixels wide gets banks in steps, most of all where they are steep. **Thin water channels** is enough to keep such a river from breaking up. Smoother banks take some tuning of settings that work together&#8202;:
>
> - **Fresh water** (depth)&#8202;: Shallower water has lower banks, and the steps show less. It applies to all lakes and rivers.
> - **Raise land**&#8202;: Moves the water's edge off the corners of the steps and onto the slope. The shallower the water, the less it takes. It lifts all the land, not only the banks.
> - **Land** width&#8202;: Keep it small. Over a wide one, the land next to the river is hardly raised.
>
> Wide rivers, lakes and the sea need none of this.

## Preview controls

- **Reset camera**
- **2D / 3D**&#8202;: Switch between the 2D and 3D views.
- **Height exaggeration**&#8202;: Stretch or flatten the heights in the 3D view (×0.1 to ×10).
- **Colors**&#8202;: Grayscale, hypsometric or realistic colors. Realistic draws a natural landscape, without towns or roads, from the heights and the ESA WorldCover land cover. Display only.
- **Water surface**&#8202;: Show or hide the water surface.
- **Sky and haze**&#8202;: Show or hide the sky and the haze in the 3D view. Realistic colors only.
- **Contours**&#8202;: Elevation contours every 5, 10, 20, 50 or 100&#8202;m, or off. Each click goes to the next interval.
- **Playable area**&#8202;: Show or hide the border of the playable area. CS1 and CS2 only.
- **Camera** (top right)&#8202;: Save the view as a PNG, as you see it in 2D or 3D. The buttons and labels on top are left out, and the credits of the map data are written in the corner.

> [!NOTE]
> During and after a Preview, the status bar shows its zoom&#8202;: the effective zoom of the area, the zoom the tiles were fetched at, and how much the terrain is enlarged (over 100%) or reduced. On the Download tab, it shows those of the heightmap download.
>
> After a Preview, it also shows how much of the area is water and how much of the land is flat (slope below 5%), hilly (5–15%) or steep (15% and over), as percentages of the whole area. The slope is measured over about 100&#8202;m, and the shares follow the changes on the Modify tab. For CS1 and CS2, only the playable area is counted.

### Moving the view

The preview moves like the map.

| | Mouse | Touch | Keyboard |
|---|---|---|---|
| Pan | Left drag | One-finger drag | Arrow keys |
| Zoom | Wheel, double-click (Shift to zoom out) | Pinch, double tap, two-finger tap to zoom out, tap then drag | + / − |
| Zoom to a rectangle | Shift + left drag | | |
| Rotate | Right drag or Ctrl + left drag | Two-finger twist | Shift + ← / → |
| Tilt (3D) | Right drag or Ctrl + left drag | Two-finger drag up or down | Shift + ↑ / ↓ |

### Elevation of a point

Click or right-click the preview (tap on a touch screen) to see the elevation and the slope there, or on water its depth and the height of the bottom. The values include the changes on the Modify tab. The slope is measured over about 100&#8202;m. Close it with ×, Escape or a click beside the area. While depth points are edited in 2D, only a right-click does this.

## Download tab

- **Output**&#8202;: What the downloads are made from&#8202;: the area of the last Preview, at the output resolution.

### Height conversion

How heights become the 16-bit values of the file.

- **Elevation scale**&#8202;: The height of the full 0–65535 range in the game (fixed for CS1 and CSM).
- **Base level**&#8202;: The height written as 0. **Adjust to min** uses the lowest point. CSM starts at −40&#8202;m, which puts the real sea level at the game's default sea height (40&#8202;m).
- **Scale mode**&#8202;:
  * Trim&#8202;: Multiplies the heights by the **Height scale** and cuts off what goes over the top.
  * Normalize&#8202;: Fits the heights from the base level to the highest point into the elevation scale. **Height scale** then shows the resulting factor, estimated from the preview (read-only).
- **Min height & Max height**&#8202;: TF3 only. Type these as Minimum Height and Maximum Height when you import the heightmap in the game's map editor, with the water level at 0.
- **Scale X, Y & Scale Z**&#8202;: UE only. Type these as the Scale of the landscape when you import the heightmap, for the real distances and the heights set here.
- **Heights that do not fit**&#8202;: While this tab is open, the preview shows in red the heights that are cut off at the top, and in purple those below the base level, which are written as 0. Display only.

### Heightmap

- **Format**&#8202;: RAW or PNG.
- The heightmap of the last Preview, with every Modify stage that is on. CS2 makes two files&#8202;: the playable map and the world map around it.
- The download is made in chunks in the background. The preview stays usable meanwhile. Keep the tab open until it ends, then save each file with **Save**.

### Map image

- **Source**&#8202;: OpenFreeMap, Mapbox or MapTiler. All work with any rotation.
  * OpenFreeMap&#8202;: No key. The map is drawn in your browser from its tiles, with the labels kept level. It counts toward the hourly limit without a key.
  * Mapbox&#8202;: Static map API. Keeps the labels level.
  * MapTiler&#8202;: Static maps (paid plan) or map tiles (free plan), turned with the labels.
- **Style, Zoom & Image size**&#8202;: Auto picks the zoom and the size that fit one tile. Set Custom for more detail (more tiles, more requests).
- **Full area**&#8202;: For CS2, take the world map instead of the playable area.

> [!NOTE]
> Mapbox and MapTiler map images count toward the plan of your key. MapTiler counts each static map or tile as 15 requests with a paid plan; with the free plan, map tiles are used (one request each). The number of requests is shown before downloading.

### OSM data

- Roads and railways from OpenStreetMap (Overpass API), for the road and rail plugins. The coordinates are moved so that the roads land on the heightmap's pixels. For CS2, the playable area.
- **Exclude paths**&#8202;: Leave out footways, paths, cycleways, steps and the like.

## History tab

The last 20 previews that succeeded, newest first, kept in your browser. A new preview of the same area replaces its earlier entry.

- Each entry has a small map picture, the preset and size, the date, the longitude and latitude, the highest and lowest height, and the shares of water and of flat, hilly and steep land. The heights and shares are those of the fetched terrain, before the changes on the Modify tab.
- Pick an entry to put its area back on the map. Nothing is fetched until you press Preview.
- The list is sorted by date. Click **Date** to sort it by longitude, latitude, or the share of water, flat, hilly or steep land instead; the arrow next to it reverses the order.
- Click the pin of an entry to keep it. Pinned entries are listed first from the next time you open the tab or change the order, do not count towards the 20, and are not removed by **Clear all**. Unpin an entry to remove it.
- The pictures are drawn from OpenFreeMap tiles, whatever the map image source on the Download tab. Previewing the same area again reuses its picture.

## Settings tab

- **API keys**&#8202;: MapTiler and Mapbox, both optional.
- **Preview resolution**&#8202;: Up to the output resolution. Default&#8202;: 2048&#8202;px on desktop, 1024&#8202;px on phones and tablets. 4096&#8202;px is offered on desktop GPUs that take it.
- **Upsampling**&#8202;: How the detail of Upsampling (Map tab) is generated&#8202;: Enhance, Margin and Damping.
- **Land colors**&#8202;: The colors of the preview. Display only.
- **Water**&#8202;: The color and the opacity of the water on the preview. Display only.
  * **Auto** (default)&#8202;: A deep blue. With the realistic colors, the shallows are lighter, and the sea turns turquoise toward the tropics.
  * **Fixed**&#8202;: The color you pick, everywhere.
  * **Opacity**&#8202;: With grayscale and the land colors. Default&#8202;: 50%, which shows the ground under the water.
  * **Opacity (realistic)**&#8202;: With the realistic colors. Default&#8202;: 100%. Shallow water is always clearer than this.
- **Ground textures**&#8202;: Your own images for the grass, the rock, the beaches (Sand) and the deserts and other bare land (Desert) of the realistic colors (PNG, JPEG or WebP, up to 20&#8202;MB; the middle square is used, resized to 512 x 512&#8202;px). An image covers 120 x 120&#8202;m of the ground and repeats, so images taken from above look more natural than close-ups. Close up the image shows; farther away only its mean color is left, with a rock pattern taken from the image for the rock. The images are kept in your browser, never sent anywhere, and are not part of project files. Display only.
- **OSM data**&#8202;: The Overpass API instance. Empty uses the public instances.
- **PNG option**&#8202;: Fast or Best compression. Both are lossless.
- **Cache for Mapterhorn**&#8202;: Off, 100, 200 or 500&#8202;MB. Keeps the terrain tiles of Mapterhorn heightmap downloads, so that downloading the same place again is quicker and uses less data. The oldest tiles go first when it is full, and nothing is kept while storage is low. Closing or reloading the page ends the cache. Default&#8202;: 200&#8202;MB on desktop, Off on phones and tablets.
- **Project**&#8202;:
  * Export&#8202;: Save the area, the height conversion, every Modify setting and the download choices to a `.terraining.json` file, without the API keys or any fetched data.
  * Import&#8202;: Read a project file, or a Ver.2 settings file.
  * Reset&#8202;: Put every Modify stage back to its defaults, keeping the area.

> [!WARNING]
> #### Preview resolution of 4096&#8202;px
>
> - The preview is heavier on the device.
> - It makes about 4 times as many tile requests as at 2048&#8202;px. The requests count toward the plan of your key.

> [!NOTE]
> The last project is kept in your browser.
