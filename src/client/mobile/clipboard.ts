const formats = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const pictureName = (type: string) => `clipboard.${type.slice(6).replace("jpeg", "jpg")}`;

/**
 * What the phone's clipboard holds: pictures, or else its text. Browsers give
 * it only when this is called at once in a tap, and may ask the user first.
 */
export async function readClipboard(): Promise<{ pictures: File[]; text: string }> {
  if (!navigator.clipboard?.read)
    throw new Error("이 브라우저는 클립보드를 읽을 수 없습니다. 클립 모양을 눌러 사진을 고르세요.");
  let items: ClipboardItem[];
  try {
    items = await navigator.clipboard.read();
  } catch {
    throw new Error("클립보드를 읽지 못했습니다. 휴대폰이 물으면 붙여넣기나 허용을 누르세요.");
  }
  const pictures: File[] = [];
  let text = "";
  for (const item of items) {
    const type = formats.find((format) => item.types.includes(format));
    if (type) pictures.push(new File([await item.getType(type)], pictureName(type), { type }));
    else if (item.types.includes("text/plain"))
      text += await (await item.getType("text/plain")).text();
  }
  return { pictures, text: pictures.length ? "" : text };
}

const heavy = 3 * 1024 * 1024;
const longest = 4096;
/** A phone hands over a copied photo as a PNG many times its size. */
export async function lighterPicture(file: File): Promise<File> {
  if (file.type !== "image/png" || file.size <= heavy) return file;
  try {
    const image = await createImageBitmap(file),
      scale = Math.min(1, longest / Math.max(image.width, image.height)),
      canvas = document.createElement("canvas");
    canvas.width = Math.round(image.width * scale);
    canvas.height = Math.round(image.height * scale);
    const context = canvas.getContext("2d")!;
    // A JPEG has no transparent parts.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
    const type = "image/jpeg",
      blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, type, 0.92));
    return blob && blob.size < file.size ? new File([blob], pictureName(type), { type }) : file;
  } catch {
    return file;
  }
}
