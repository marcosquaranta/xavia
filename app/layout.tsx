// v6 - fix event handlers client components
import './globals.css';
import type { Metadata } from 'next';
import MantenerSesion from '@/components/MantenerSesion';
export const metadata: Metadata = { title: 'XaviaApp · Gestión de cultivos hidropónicos', description: 'Sistema de gestión integral para cultivos hidropónicos' };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="es"><body><MantenerSesion />{children}</body></html>;
}
