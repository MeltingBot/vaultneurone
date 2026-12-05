// ─── BackendIcon ─────────────────────────────────────────────

import { getHostAPI } from '../../hostAPI.ts';

interface BackendIconProps {
  type: 's3' | 'webdav' | 'fs';
  size?: number;
}

export function BackendIcon({ type, size = 16 }: BackendIconProps) {
  const { icons } = getHostAPI();

  switch (type) {
    case 's3': {
      const Icon = icons.HardDrive;
      return <Icon size={size} />;
    }
    case 'webdav': {
      const Icon = icons.Globe;
      return <Icon size={size} />;
    }
    case 'fs': {
      const Icon = icons.Folder;
      return <Icon size={size} />;
    }
  }
}
