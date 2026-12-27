import Resizer from "react-image-file-resizer";
import type { FileItem } from "@/components/Common/AttachmentsUpload";
import { isBrowserRenderableImage } from "@/lib/media/browserRenderableImage";
import { planUploadFile } from "@/lib/media/heicToJpeg";

export const isImage = (file: File): boolean => {
  return isBrowserRenderableImage(file.type, file.name);
};

export const processFiles = async (files: FileList, startingId: number) => {
    const  newFileItems: FileItem[] = await Promise.all(
      Array.from(files).map(async (original, index) => {
        const { file } = await planUploadFile(original);
        if (isImage(file)) {
          if (file.size / (1024 ** 2) > 2) {
            const resizedImage = await imageResizer(file);
            console.log("🚀 ~ Array.from ~ resizedImage:", resizedImage)
            return { id: startingId + index, file: resizedImage as File };

          }
          else {
            return { id: startingId + index, file: file as File };
          }
        } else {
          return { id: startingId + index, file };
        }
      })
    );
    return newFileItems
  }
export const cropToCircle = (file: File): Promise<Blob> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = function (e) {
        const img = document.createElement("img");
        img.onload = function () {
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            reject(new Error("Could not get canvas context"));
            return;
          }

          const size = Math.min(img.width, img.height);
          canvas.width = size;
          canvas.height = size;

          ctx.beginPath();
          ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
          ctx.closePath();
          ctx.clip();

          const offsetX = (img.width - size) / 2;
          const offsetY = (img.height - size) / 2;
          ctx.drawImage(img, -offsetX, -offsetY, img.width, img.height);

          canvas.toBlob((blob) => {
            if (!blob) {
              reject(new Error("Canvas to Blob conversion failed"));
              return;
            }
            resolve(blob);
          }, "image/png");
        };
        img.onerror = () => reject(new Error("Image loading error"));
        img.src = e.target?.result as string;
      };
      reader.onerror = () => reject(new Error("File reading error"));
      reader.readAsDataURL(file);
    });
};

export const convertFileToBase64 = (file: any) => {
    console.log("🚀 ~ convertFileToBase64 ~ file:", file)
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = (error) => reject(error);
      reader.readAsDataURL(file);
    });
}

export const getFileTypeFromBase64 = (base64: string): string | null => {
  const matches = base64.match(/^data:(.+?);base64,/);
  return matches ? matches[1] : null;
}

export const blobToBase64 = function (url: string) {
    return fetch(url)
      .then(function (response) {
        return response.blob();
      })
      .then(function (blob) {
        var type = blob.type;
        var size = blob.size;
        return new Promise(function (resolve, reject) {
          const reader = new FileReader();
          reader.onerror = reject;
          reader.readAsDataURL(blob);
          reader.onloadend = function () {
            return resolve(reader.result);
          };
        });
      });
};


export async function imageResizer  (file:File)  {
  const resizeFile = (file:File) =>
  new Promise((resolve) => {
    Resizer.imageFileResizer(
      file,
      1600,
      900,
      "WEBP",
      100,
      0,
      (uri) => {
        resolve(uri);
      },
      "file"
    );
  });
  try {
      const image = await resizeFile(file);
      return image


    } catch (err) {
      console.warn("[imageResizer] Could not resize the image", err instanceof Error ? err.message : "unknown");
    }
  return undefined;
}

export function convertTimestampToFormattedDate(timestamp: number): string {
  const milliseconds = timestamp * 1000;

  const date = new Date(milliseconds);

  const formattedDate = date.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });

  return formattedDate;
}
