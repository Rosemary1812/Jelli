type Size = { width: number; height: number };
export type Crop = { x: number; y: number; side: number };

// Keep the same source pixel at the center during zoom, unless an edge would show.
export function cropAt(size: Size, zoom: number, current?: Crop, dx = 0, dy = 0): Crop {
  const side = Math.max(1, Math.round(Math.min(size.width, size.height) / zoom));
  const edge = (length: number, center: number) => Math.max(0, Math.min(length - side, Math.round(center - side / 2)));
  return {
    x: edge(size.width, current ? current.x + current.side / 2 - dx : size.width / 2),
    y: edge(size.height, current ? current.y + current.side / 2 - dy : size.height / 2),
    side,
  };
}
