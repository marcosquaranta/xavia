import { getIronSession, SessionOptions } from 'iron-session';
import { cookies } from 'next/headers';
import bcrypt from 'bcryptjs';
import { readSheet } from './sheets';
import type { Usuario, UsuarioPublico, Rol } from './types';

export interface SessionData { email?: string; rol?: Rol; nombre?: string; loggedIn: boolean; }

// Cuánto dura el ingreso. Eran 7 días FIJOS desde que se ponía la clave: usar la app no los
// estiraba, así que el celular pedía la clave todas las semanas. Ahora son 400 días —el
// máximo que acepta un navegador— y se renuevan con el uso (ver /api/auth/renovar), o sea
// que el que entra seguido no vuelve a poner la clave.
//
// `ttl` va junto con `maxAge`: uno es cuánto guarda el navegador la cookie y el otro cuánto
// vale lo que hay adentro. Sin ttl, iron-session la vence a los 14 días igual.
const DURACION_SESION = 60 * 60 * 24 * 400;

export const sessionOptions: SessionOptions = {
  password: process.env.SESSION_SECRET || 'fallback_dev_secret_min_32_chars_long_x',
  cookieName: 'xaviaapp_session',
  ttl: DURACION_SESION,
  cookieOptions: { secure: process.env.NODE_ENV === 'production', httpOnly: true, sameSite: 'lax', maxAge: DURACION_SESION },
};

export async function getSession() { return await getIronSession<SessionData>(cookies(), sessionOptions); }

// Con una sesión que dura más de un año, la cookie sola no alcanza: a alguien que se da de
// baja le seguiría abriendo la app. Se mira la hoja Usuarios, con memoria de 10 minutos para
// no leerla en cada pantalla. Si la hoja no contesta vale la cookie: un corte de Google no
// tiene que dejar a todos afuera.
let usuariosVistos: { filas: Usuario[]; hasta: number } | null = null;
async function usuariosAlDia(): Promise<Usuario[]> {
  if (usuariosVistos && usuariosVistos.hasta > Date.now()) return usuariosVistos.filas;
  const filas = await readSheet<Usuario>('Usuarios').catch(() => [] as Usuario[]);
  if (filas.length) usuariosVistos = { filas, hasta: Date.now() + 10 * 60 * 1000 };
  return filas.length ? filas : (usuariosVistos?.filas || []);
}

export async function getCurrentUser(): Promise<UsuarioPublico | null> {
  const session = await getSession();
  if (!session.loggedIn || !session.email || !session.rol || !session.nombre) return null;
  const usuarios = await usuariosAlDia();
  if (usuarios.length) {
    const mail = session.email.toLowerCase().trim();
    const u = usuarios.find((x) => String(x.email).toLowerCase().trim() === mail);
    if (!u || u.activo !== 'SI') return null;
    return { email: session.email, rol: u.rol || session.rol, nombre: u.nombre || session.nombre };
  }
  return { email: session.email, rol: session.rol, nombre: session.nombre };
}

export async function isAdmin(): Promise<boolean> { const user = await getCurrentUser(); return user?.rol === 'admin'; }

export async function authenticate(email: string, password: string): Promise<UsuarioPublico | null> {
  if (!email || !password) return null;
  const usuarios = await readSheet<Usuario>('Usuarios');
  const user = usuarios.find((u) => u.email.toLowerCase().trim() === email.toLowerCase().trim() && u.activo === 'SI');
  if (!user || !user.password_hash || user.password_hash === 'PENDIENTE_GENERAR_DESDE_APP') return null;
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) return null;
  return { email: user.email, rol: user.rol, nombre: user.nombre };
}

export async function hashPassword(password: string): Promise<string> { return bcrypt.hash(password, 10); }
