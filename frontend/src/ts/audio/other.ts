import { resolveAssetUrl } from "../nimi/asset-url";
import { getHowl, playFromStart } from "./howler";

export async function playTimeWarning(): Promise<void> {
  playFromStart(await getHowl(resolveAssetUrl("sounds/timeWarning.wav")));
}

export async function playFartReverb(): Promise<void> {
  playFromStart(await getHowl(resolveAssetUrl("sounds/fart-reverb.wav")));
}
