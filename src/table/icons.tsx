const PATHS: Record<string, string> = {
  move: "M5 3l14 8-6 2-3 6z", marquee: "M4 8V4h4M12 4h4M20 4v4M20 12v4M20 20h-4M12 20H8M4 20v-4M4 12v-1", ruler: "M3 17L17 3l4 4L7 21zM7 13l2 2M10 10l2 2M13 7l2 2",
  point: "M12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0M12 2v4M12 18v4M2 12h4M18 12h4", pen: "M4 20l1-5L16 4l4 4L9 19zM14 6l4 4", text: "M5 6V4h14v2M12 4v16M9 20h6",
  fog: "M5 13a4 4 0 0 1 1-8 6 6 0 0 1 11 2 3.5 3.5 0 0 1 1 6zM4 17h12M8 21h12", line: "M5 19L19 5", rect: "M4 6h16v12H4z", circle: "M12 12m-8 0a8 8 0 1 0 16 0a8 8 0 1 0-16 0", polygon: "M12 3l9 7-4 10H7L3 10z",
  image: "M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 5M15 9h.01", plus: "M12 5v14M5 12h14", close: "M6 6l12 12M18 6L6 18", more: "M5 12h.01M12 12h.01M19 12h.01", down: "M6 9l6 6 6-6", link: "M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 12m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0", hide: "M3 3l18 18M10 6a9 9 0 0 1 12 6 13 13 0 0 1-3 4M6 7a14 14 0 0 0-4 5s4 7 10 7a9 9 0 0 0 4-1", lock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4", unlock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8-1",
  copy: "M8 8h12v12H8zM16 8V4H4v12h4", trash: "M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14", up: "M12 19V6M6 11l6-6 6 6M5 21h14", bottom: "M12 5v13M6 13l6 6 6-6M5 3h14", grid: "M4 4h16v16H4zM4 9.300h16M4 14.700h16M9.300 4v16M14.700 4v16", home: "M4 11l8-7 8 7v9H4zM10 20v-6h4v6", crown: "M3 18h18M4 15L3 7l5 4 4-6 4 6 5-4-1 8z", view: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  pack: "M4 8l8-4 8 4v9l-8 4-8-4zM4 8l8 4 8-4M12 12v9", edit: "M4 20l1-5L16 4l4 4L9 19z", exit: "M10 4H4v16h6M14 8l4 4-4 4M18 12H9",
};
export const Icon = ({ name }: { name: string }) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>;
