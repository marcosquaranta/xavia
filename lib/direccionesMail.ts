// ── Las direcciones de un campo de mail ──────────────────────────────────────────────
//
// En la ficha del cliente se escribe de todas las formas: "a@x.com, b@x.com", con punto y
// coma, con un nombre adelante, con espacios. Mandar el campo entero como UNA dirección
// hace que Resend la descarte y el cliente no reciba nada — y como la copia interna sí
// sale, desde afuera parece que se envió bien.
//
// Vive solo acá, sin imports, porque lo usan los recordatorios de cobro, las facturas y
// los remitos. Estaba adentro de lib/recordatoriosCobro.ts, que arrastra media app: los
// remitos no pueden depender de eso para saber separar dos mails por una coma.
export function direccionesDeMail(texto: any): string[] {
  return String(texto || '')
    .split(/[,;\s]+/)
    .map((x) => x.trim().replace(/^<|>$/g, ''))
    .filter((x) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x));
}
