// Our own worker around Texyon's, so that it can always be killed.
import { TexyonEngine } from "/texyon/index.js";
let engine;
onmessage = async ({ data }) => {
  try {
    if (data.files) {
      engine ??= await TexyonEngine.create({ raster: true });
      const result = await engine.compile(data.files, undefined, 1);
      postMessage({ pages: result.preview.pages.length, rasters: result.rasters.length, outcome: result.outcome, aborted: result.aborted });
    }
  } catch (error) { postMessage({ error: String(error) }); }
};
postMessage({ ready: true });
