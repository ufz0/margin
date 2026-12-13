function Svg({ size = 18, children, ...props }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

export function LogoMark({ size = 30 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="2.25" y="2.25" width="27.5" height="27.5" rx="8.5" fill="var(--bg-raised)" />
      <rect
        x="2.25"
        y="2.25"
        width="27.5"
        height="27.5"
        rx="8.5"
        stroke="var(--border-strong)"
        strokeWidth="0.9"
      />
      <path d="M10.5 20.5V11.5" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" />
      <path d="M15.5 20.5V11.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.5" />
      <path d="M20 20.5V11.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.5" />
      <path d="M15.2 14.4h8.3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" opacity="0.25" />
    </svg>
  );
}

export const Plus = (p) => (
  <Svg {...p}>
    <path d="M12 5v14M5 12h14" />
  </Svg>
);

export const FilePlus = (p) => (
  <Svg {...p}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
    <path d="M12 12v6M9 15h6" />
  </Svg>
);

export const FolderPlus = (p) => (
  <Svg {...p}>
    <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v7.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    <path d="M12 11.5v5M9.5 14h5" />
  </Svg>
);

export const Folder = (p) => (
  <Svg {...p}>
    <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v7.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </Svg>
);

export const FolderOpen = (p) => (
  <Svg {...p}>
    <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v1" />
    <path d="M3 10h18l-2.2 8.2a2 2 0 0 1-1.9 1.4H5.6a2 2 0 0 1-1.9-1.4z" />
  </Svg>
);

export const FileText = (p) => (
  <Svg {...p}>
    <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
    <path d="M14 3v5h5" />
    <path d="M9 13h6M9 16.5h4" />
  </Svg>
);

export const ChevronRight = (p) => (
  <Svg {...p}>
    <path d="m9 6 6 6-6 6" />
  </Svg>
);

export const ChevronDown = (p) => (
  <Svg {...p}>
    <path d="m6 9 6 6 6-6" />
  </Svg>
);

export const MoreHorizontal = (p) => (
  <Svg {...p}>
    <circle cx="5.5" cy="12" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none" />
    <circle cx="18.5" cy="12" r="1.1" fill="currentColor" stroke="none" />
  </Svg>
);

export const PanelLeft = (p) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M9 4v16" />
  </Svg>
);

export const Pencil = (p) => (
  <Svg {...p}>
    <path d="M4 20h4.2L20 8.2a2.1 2.1 0 0 0-3-3L5.2 17z" />
    <path d="m14.8 6.4 3 3" />
  </Svg>
);

export const Trash = (p) => (
  <Svg {...p}>
    <path d="M4 7h16M9.5 7V5a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v2" />
    <path d="m6.5 7 .8 12a2 2 0 0 0 2 1.9h5.4a2 2 0 0 0 2-1.9l.8-12" />
    <path d="M10 11v5.5M14 11v5.5" />
  </Svg>
);

export const Move = (p) => (
  <Svg {...p}>
    <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.5h7.5A2.5 2.5 0 0 1 21 10v7.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
    <path d="M9.5 14.5h6M13 12l2.5 2.5L13 17" />
  </Svg>
);

export const Pin = (p) => (
  <Svg {...p}>
    <path d="M9.4 3.5h5.2l.5 5.1 2.6 2.2V12H6.3v-1.2l2.6-2.2z" />
    <path d="M12 12v8.5" />
  </Svg>
);

export const PinOff = (p) => (
  <Svg {...p}>
    <path d="M9.4 3.5h5.2l.5 5.1 2.6 2.2V12H6.3v-1.2l2.6-2.2z" />
    <path d="M12 12v8.5" />
    <path d="m4 4 16 16" />
  </Svg>
);

export const LogOut = (p) => (
  <Svg {...p}>
    <path d="M9 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h3" />
    <path d="m15 8 4 4-4 4M19 12H9" />
  </Svg>
);

export const Sun = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="3.6" />
    <path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4" />
  </Svg>
);

export const Moon = (p) => (
  <Svg {...p}>
    <path d="M20 14.3A8.4 8.4 0 0 1 9.7 4 8.4 8.4 0 1 0 20 14.3z" />
  </Svg>
);

export const Check = (p) => (
  <Svg {...p}>
    <path d="m5 12.5 4.5 4.5L19 7" />
  </Svg>
);

export const CheckCircle = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="m8 12.3 2.6 2.7L16 9.5" />
  </Svg>
);

export const Cloud = (p) => (
  <Svg {...p}>
    <path d="M7 18.5a4.5 4.5 0 0 1-.6-9 5.6 5.6 0 0 1 10.8-1.2A4 4 0 0 1 17.5 18.5z" />
  </Svg>
);

export const CloudOff = (p) => (
  <Svg {...p}>
    <path d="M7 18.5a4.5 4.5 0 0 1-.6-9 5.7 5.7 0 0 1 2.2-2.3" />
    <path d="M10.2 4.6a5.6 5.6 0 0 1 7 3.7A4 4 0 0 1 19.4 15" />
    <path d="m4 4 16 16" />
  </Svg>
);

export const Users = (p) => (
  <Svg {...p}>
    <circle cx="9" cy="8" r="3.2" />
    <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
    <path d="M16 5.2a3.2 3.2 0 0 1 0 6.1" />
    <path d="M17.5 13.6a5.5 5.5 0 0 1 3 5" />
  </Svg>
);

export const User = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="8" r="3.6" />
    <path d="M5.5 19.5a6.5 6.5 0 0 1 13 0" />
  </Svg>
);

export const Upload = (p) => (
  <Svg {...p}>
    <path d="M12 15V4.5" />
    <path d="m7.5 9 4.5-4.5L16.5 9" />
    <path d="M4.5 16.5v2a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2" />
  </Svg>
);

export const Eye = (p) => (
  <Svg {...p}>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
    <circle cx="12" cy="12" r="3" />
  </Svg>
);

export const Columns = (p) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <path d="M12 4v16" />
  </Svg>
);

export const PencilLine = (p) => (
  <Svg {...p}>
    <path d="M4 20h4l11.2-11.2a2.1 2.1 0 0 0-3-3L5 17z" />
    <path d="M13 6h7M13 10h7M13 14h4" opacity="0.45" />
  </Svg>
);

export const X = (p) => (
  <Svg {...p}>
    <path d="m6 6 12 12M18 6 6 18" />
  </Svg>
);

export const Search = (p) => (
  <Svg {...p}>
    <circle cx="11" cy="11" r="6.5" />
    <path d="m16 16 4.5 4.5" />
  </Svg>
);

export const Loader = (p) => (
  <Svg {...p}>
    <path d="M12 3a9 9 0 1 0 9 9" />
  </Svg>
);

export const Menu = (p) => (
  <Svg {...p}>
    <path d="M4 7h16M4 12h16M4 17h16" />
  </Svg>
);

export const ArrowRight = (p) => (
  <Svg {...p}>
    <path d="M4 12h15M13 6l6 6-6 6" />
  </Svg>
);

export const ArrowLeft = (p) => (
  <Svg {...p}>
    <path d="M20 12H5M11 6l-6 6 6 6" />
  </Svg>
);

export const Settings = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.9 19.3a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.7 8.9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09A1.7 1.7 0 0 0 15.1 4.7a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.16.39.52.78 1.03.94H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1.06z" />
  </Svg>
);

export const Shield = (p) => (
  <Svg {...p}>
    <path d="M12 3 5 6v5.5c0 4.3 2.9 8.1 7 9.5 4.1-1.4 7-5.2 7-9.5V6z" />
    <path d="m9 12 2 2 4-4" />
  </Svg>
);

export const AlertCircle = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7.5v5.5M12 16.3v.2" />
  </Svg>
);

export const WifiOff = (p) => (
  <Svg {...p}>
    <path d="m3 3 18 18" />
    <path d="M8.5 15.5a5 5 0 0 1 7 0" />
    <path d="M5.5 12a10 10 0 0 1 4-2.4M14.5 9.6a10 10 0 0 1 4 2.4" />
    <path d="M2 8.8a14.8 14.8 0 0 1 5-2.7M17 6.1a14.8 14.8 0 0 1 5 2.7" />
    <path d="M12 19h.01" />
  </Svg>
);

export const Bold = (p) => (
  <Svg {...p}>
    <path d="M7 4.5h6.2a3.75 3.75 0 0 1 0 7.5H7z" />
    <path d="M7 12h7a3.75 3.75 0 0 1 0 7.5H7z" />
  </Svg>
);

export const Italic = (p) => (
  <Svg {...p}>
    <path d="M19 4h-8M13 20H5M15 4 9 20" />
  </Svg>
);

export const Strikethrough = (p) => (
  <Svg {...p}>
    <path d="M16.5 6.2A4.7 4.7 0 0 0 12.3 4C9.7 4 7.6 5.4 7.6 7.5c0 1.6 1.1 2.7 3.4 3.4" />
    <path d="M7.5 17.8A4.7 4.7 0 0 0 11.7 20c2.6 0 4.7-1.4 4.7-3.5 0-1.6-1.1-2.7-3.4-3.4" />
    <path d="M4 12h16" />
  </Svg>
);

export const Code = (p) => (
  <Svg {...p}>
    <path d="m8 6-6 6 6 6M16 6l6 6-6 6" />
  </Svg>
);

export const Link = (p) => (
  <Svg {...p}>
    <path d="M10 13.5a5 5 0 0 0 7.1.4l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1" />
    <path d="M14 10.5a5 5 0 0 0-7.1-.4l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1" />
  </Svg>
);

export const Copy = (p) => (
  <Svg {...p}>
    <rect x="9" y="9" width="11" height="11" rx="2" />
    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
  </Svg>
);

export const Download = (p) => (
  <Svg {...p}>
    <path d="M12 3v12M7.5 10.5 12 15l4.5-4.5" />
    <path d="M5 20h14" />
  </Svg>
);

export const Globe = (p) => (
  <Svg {...p}>
    <circle cx="12" cy="12" r="9" />
    <path d="M3.5 9h17M3.5 15h17M12 3c2.3 2.4 3.5 5.4 3.5 9s-1.2 6.6-3.5 9c-2.3-2.4-3.5-5.4-3.5-9S9.7 5.4 12 3z" />
  </Svg>
);

export const Lock = (p) => (
  <Svg {...p}>
    <rect x="5" y="10" width="14" height="10" rx="2.2" />
    <path d="M8.3 10V7.5a3.7 3.7 0 0 1 7.4 0V10" />
    <path d="M12 14v2.5" />
  </Svg>
);

export const Image = (p) => (
  <Svg {...p}>
    <rect x="3" y="4" width="18" height="16" rx="2.5" />
    <circle cx="8.6" cy="9.4" r="1.4" />
    <path d="m21 15-4.6-4.6L5.2 20" />
  </Svg>
);
