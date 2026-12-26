import sharp from "sharp";

/* eslint-disable @typescript-eslint/no-explicit-any */
/** On an ordinary processor the first takes about a second a picture; InceptionV3 is more accurate and takes about six. */
const MODELS: Record<string, number> = { MobileNetV2Mid: 224, MobileNetV2: 224, InceptionV3: 299 };
const NAME = process.env.NSFW_MODEL || "MobileNetV2Mid";
const SIZE = MODELS[NAME];
type Classify = (rgb: Uint8Array) => Promise<number>;
let model: Promise<Classify | null> | undefined;

/** The packages are large, so they are optional: the Docker image has them, `npm install` alone doesn't. */
async function load(size: number): Promise<Classify | null> {
  const pack = async (name: string): Promise<any> => {
    const m = await import(name);
    return m.tensor3d || m.load ? m : m.default;
  };
  try {
    const tf = await pack("@tensorflow/tfjs");
    await tf.ready();
    const net = await (await pack("nsfwjs")).load(NAME);
    console.log(`NSFW model ${NAME} loaded.`);
    return async (rgb) => {
      const input = tf.tensor3d(rgb, [size, size, 3], "int32");
      try {
        const out = (await net.classify(input, 5)) as { className: string; probability: number }[];
        return out.filter((c) => c.className === "Porn" || c.className === "Hentai").reduce((n, c) => n + c.probability, 0);
      } finally {
        input.dispose();
      }
    };
  } catch (e) {
    console.log("NSFW model not available:", e instanceof Error ? e.message.split("\n")[0] : e);
    return null;
  }
}

export async function nsfwScore(jpeg: Buffer): Promise<number | null> {
  if (!SIZE) return null; // "off", or a name that doesn't exist
  const classify = await (model ??= load(SIZE));
  if (!classify) return null;
  try {
    return await classify(await sharp(jpeg).resize(SIZE, SIZE, { fit: "fill" }).removeAlpha().raw().toBuffer());
  } catch {
    return null;
  }
}
