# LA Accesorios

Tienda argentina para Vercel, con Node.js 24, Supabase y Mercado Pago Checkout Pro. La foto de portada es ilustrativa. El catálogo arranca vacío para cargar productos, precios y fotos reales desde el panel.

## Vista local

Ejecutá `npm run dev` y abrí [localhost:3000](http://localhost:3000). No requiere instalar dependencias. Sin credenciales, la portada funciona y muestra el estado de apertura del catálogo. Para conectar Supabase en local, copiá `.env.example` a `.env`, completá las claves y usá `APP_URL=http://localhost:3000`. Checkout requiere HTTPS y una URL pública para las notificaciones.

## Publicación

1. Creá un proyecto de Supabase. En **SQL Editor**, ejecutá `db/schema.sql` una sola vez en el proyecto nuevo.
2. En Supabase Auth, activá el acceso con correo y la confirmación de registros. Configurá SMTP propio para enviar a clientes. En **Email Templates → Reset Password**, usá una plantilla que incluya `{{ .Token }}` como código de recuperación, por ejemplo `<p>Tu código para LA Accesorios es {{ .Token }}.</p>`. Conservá el enlace estándar de confirmación de registro. Ajustá el mínimo de contraseña a 10 caracteres.
3. Subí la carpeta descomprimida a un repositorio privado de GitHub e importalo en Vercel. Usá el preset **Other**, Node.js 24 y la configuración incluida. Cargá las variables de `.env.example` en **Settings → Environment Variables**. `APP_URL` debe ser la URL HTTPS pública definitiva, sin rutas. En **Auth → URL Configuration** de Supabase, usá esa misma dirección como **Site URL**. Usá las claves JWT heredadas **anon** y **service_role** de Supabase para las variables correspondientes.
4. Creá una integración **Checkout Pro** en Mercado Pago Argentina. Cargá el Access Token de la cuenta que recibe los cobros como `MP_ACCESS_TOKEN`. En **Webhooks** configurá el evento **Pagos** con `https://TU-DOMINIO/api/webhook` y cargá la firma secreta como `MP_WEBHOOK_SECRET`. Volvé a desplegar tras actualizar las variables. El endpoint debe poder recibir solicitudes públicas de Mercado Pago.
5. Tu hermana registra su correo desde **Mi cuenta** y confirma el enlace. Después ejecutá este SQL con su correo. Para dar acceso a otra persona repetí el paso con su propia cuenta.

   ```sql
   insert into public.admins(user_id)
   select id from auth.users where lower(email)=lower('correo-de-tu-hermana@example.com')
     and email_confirmed_at is not null
   on conflict do nothing;
   ```

6. Ingresá al **Panel de administración** desde el menú, publicá los productos y comprobá el flujo con credenciales, comprador y medios de prueba compatibles con Checkout Pro. Probá confirmar el correo, iniciar sesión, editar un producto, pagar, recibir la notificación y verificar el stock y el historial desde dos cuentas distintas. Usá un proyecto separado para pruebas si está disponible.

## Operación de la tienda

- Cargá un producto por modelo o variante con stock independiente. Se aceptan fotos JPEG, PNG y WebP de hasta 2 MB.
- El stock que se edita es el inventario físico disponible antes de las reservas activas. El catálogo resta las reservas durante 30 minutos. El pago aprobado descuenta el inventario. Si un pago tardío llega sin stock disponible, queda marcado para revisión.
- Desde el panel se ve el correo del comprador y se puede marcar un pedido pagado como entregado. En esta versión, la entrega en Rosario se coordina por correo. Antes de publicar, confirmá con la tienda los costos, cobertura, plazos y condiciones de venta que va a informar.
- Las devoluciones se gestionan en Mercado Pago. Revisá los pagos tardíos y cobros adicionales desde el panel. Si recuperás un producto devuelto, ajustá el stock desde inventario después de comprobarlo.
- La tienda usa cookies HttpOnly con Secure en producción, verifica sesión y rol en el servidor y deja las tablas de negocio inaccesibles para los roles públicos. Los datos de tarjeta se ingresan en Mercado Pago. Mantené las claves de servicio y pagos en las variables privadas de Vercel. La sesión dura lo configurado para el token en Supabase y solicita ingresar otra vez al vencer.
- Revisá los datos y términos de la tienda antes de ponerla a disposición de clientes. El proyecto incluye una pantalla básica de privacidad.
