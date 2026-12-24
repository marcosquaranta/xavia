'use client';
import { useEffect } from 'react';

const CLAVE = 'xavia_sesion_renovada';
const UN_DIA = 24 * 60 * 60 * 1000;

// Renueva el ingreso una vez por día de uso. No muestra nada y si falla no molesta: la
// próxima vez que se abra la app lo vuelve a intentar.
export default function MantenerSesion() {
  useEffect(() => {
    const renovar = () => {
      try {
        if (Date.now() - Number(localStorage.getItem(CLAVE) || 0) < UN_DIA) return;
      } catch { /* navegador sin almacenamiento: se renueva siempre */ }
      fetch('/api/auth/renovar', { method: 'POST' })
        .then((r) => { if (r.ok) localStorage.setItem(CLAVE, String(Date.now())); })
        .catch(() => {});
    };
    renovar();
    // En el celular la app queda abierta días sin recargarse: se mira también al volver.
    const alVolver = () => { if (document.visibilityState === 'visible') renovar(); };
    document.addEventListener('visibilitychange', alVolver);
    return () => document.removeEventListener('visibilitychange', alVolver);
  }, []);
  return null;
}
