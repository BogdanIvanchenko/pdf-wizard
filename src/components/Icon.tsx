const paths = {
  edit: 'M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  copyRight: 'M4 12h12M12 7l5 5-5 5M20 5v14',
  copyLeft: 'M20 12H8M12 7l-5 5 5 5M4 5v14',
  plus: 'M12 5v14M5 12h14',
  file: 'M14 3H6v18h12V7l-4-4zM14 3v4h4',
  text: 'M5 6h14M12 6v13M9 19h6',
  download: 'M12 4v11M7 10l5 5 5-5M5 20h14',
  compress: 'M8 4l4 4 4-4M8 20l4-4 4 4M4 12h16',
  undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 010 12h-3',
  redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 000 12h3',
  split: 'M4 5h16v14H4zM12 5v14',
  close: 'M6 6l12 12M18 6L6 18',
  clear: 'M5 12h14',
  cursor: 'M5 3l14 8-6 2-2 6z',
  textAdd: 'M4 6h10M9 6v12M15 15h6M18 12v6',
  sign: 'M3 16c2.5 0 3.5-8 5.5-8S9 16 11 16s2-4 3.5-4 1 3 2.5 3 2-1.5 3-1.5M3 20h18',
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={paths[name]} />
    </svg>
  );
}
