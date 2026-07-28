"use client";

import { useEffect, useState } from "react";

import { apiBlob, encodePathSegment } from "@/lib/api";

type ImageSource = { name: string; url: string };

export function ExecutionImages({
  projectId,
  images,
}: {
  projectId: number;
  images: string[];
}) {
  const [sources, setSources] = useState<ImageSource[]>([]);

  useEffect(() => {
    let current = true;
    const urls = new Set<string>();
    const revoke = (url: string) => {
      URL.revokeObjectURL(url);
      urls.delete(url);
    };
    const revokeAll = () => {
      [...urls].forEach(revoke);
    };

    setSources([]);
    Promise.all(
      images.map(async (name): Promise<ImageSource | null> => {
        try {
          const blob = await apiBlob(
            `/projects/${projectId}/outputs/${encodePathSegment(name)}`,
          );
          const url = URL.createObjectURL(blob);
          urls.add(url);
          if (!current) {
            revoke(url);
            return null;
          }
          return { name, url };
        } catch {
          return null;
        }
      }),
    ).then((next) => {
      if (current) {
        setSources(next.filter((item): item is ImageSource => item !== null));
      }
    });

    return () => {
      current = false;
      revokeAll();
    };
  }, [images, projectId]);

  if (!sources.length) return null;
  return (
    <div className="execution-images">
      {sources.map(({ name, url }) => (
        // The blob URL is created from an authenticated backend response.
        // eslint-disable-next-line @next/next/no-img-element
        <img key={name} src={url} alt={name} />
      ))}
    </div>
  );
}
