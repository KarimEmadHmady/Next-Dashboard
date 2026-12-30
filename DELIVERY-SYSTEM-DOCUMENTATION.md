# Delivery System Documentation (Project A)

A reverse-engineered reference of the existing delivery management feature, written so an equivalent system can be built in Project B without returning to this repository.

**How this was produced.** Every statement comes from reading the source at commit `0d3681e`. The server was not started, no database was contacted, and no HTTP request was made to the application. A few behaviours were checked in isolation, in memory, and are labelled as such.

**Status labels**

| Label | Meaning |
|---|---|
| ✅ Implemented | Code exists and is connected end to end |
| 🟡 Partial | Exists, but incomplete, disconnected, or behaves differently from what its UI says |
| ❌ Missing | No code found |
| ❔ Not verified | Reasoned from code, but runtime behaviour was not confirmed |

**Path shorthand**

- `BE/` = `backend-qr-code/`
- `FE/` = `Fronrend-qr-code/` (the directory name really is spelled this way)
- `[sub]` = the App Router segment `[subdomain]`

---

## Contents

0. [Summary: what exists and what does not](#0-summary-what-exists-and-what-does-not)
1. [Architecture](#1-architecture)
2. [Creating a delivery employee](#2-creating-a-delivery-employee)
3. [Authentication](#3-authentication)
4. [Routes and access restrictions](#4-routes-and-access-restrictions)
5. [PWA](#5-pwa)
6. [Orders management](#6-orders-management)
7. [Status workflow](#7-status-workflow)
8. [Notifications and realtime](#8-notifications-and-realtime)
9. [Database schema](#9-database-schema)
10. [Backend API reference](#10-backend-api-reference)
11. [Security and tenant isolation](#11-security-and-tenant-isolation)
12. [Environment variables and dependencies](#12-environment-variables-and-dependencies)
13. [Implementation guide for Project B](#13-implementation-guide-for-project-b)
14. [Not verified](#14-not-verified)

---

## 0. Summary: what exists and what does not

"Courier" below means a delivery employee (`DeliveryPerson`). "Manager" means whoever is logged in with the restaurant account.

| Capability | Status | Note |
|---|---|---|
| Create, edit, delete couriers | ✅ | Delete is permanent, with no check for active orders or unsettled cash |
| Disable a courier account | ❌ | `isAvailable` only affects assignment, not login |
| Dedicated courier login URL | ✅ | `/{sub}/delivery-person/login`, shown to managers with a copy button |
| First login: phone, then create password | 🟡 | Works, by phone **or email**. There is **no OTP or phone verification** |
| Password reset or change | ❌ | No endpoint and no UI |
| Token refresh or revocation | ❌ | 2-day JWT. Deleting the courier blocks most endpoints, but not all ([3.4](#34-password-and-token-details)) |
| Courier dashboard | ✅ | Client-side guard only |
| Role-based API authorization | ❌ | **Courier tokens are accepted by manager endpoints** |
| Separate courier PWA manifest | ✅ | Own name, scope, start URL |
| Service worker, offline support | 🟡 | `sw.js` is generated, but its registration code is not loaded by App Router pages ([5.4](#54-service-worker)) |
| Manual assignment, reassignment | ✅ | Reassignment overwrites; no history |
| Automatic assignment | ✅ | Optional, triggered when an order becomes `ready` |
| Status workflow | 🟡 | 8 statuses, almost no server-side transition rules |
| Order timeline | 🟡 | Timestamps on the order document, no event log |
| Cash collection and handover | ✅ | A separate state machine |
| Courier location | 🟡 | Every 5 minutes, only while the page is open |
| In-app notifications, push, email, SMS | ❌ | Only 60-second polling plus a sound |
| WebSocket, Socket.IO, Firebase | ❌ | |
| Customer order tracking | ❌ | The setting `allowCustomerTracking` exists, but nothing reads it |
| Courier ratings | 🟡 | Aggregated from `order.rating`, which no endpoint ever sets |
| Branches | ❌ | A tenant is a single restaurant |
| WooCommerce or other external orders | ❌ | |

---

## 1. Architecture

### 1.1 Overview

```
 Customer menu            Manager dashboard              Courier portal
 /{sub}                   /{sub}/dashboard/...           /{sub}/delivery-person/...
     |                    localStorage.token             localStorage.deliveryPersonToken
     |                          |                               |
     +--------------------------+-------------------------------+
                                |
              FE/utils/api.ts (axios: picks token, adds ?subdomain=)
                                |  HTTPS + JSON, polling only
                                v
                     BE/app.js (Express 5)
     subdomainMiddleware -> authenticate -> subscription checks -> requireDeliveryEnabled
                                |
             routes -> controllers -> services -> Mongoose models
                                |
                             MongoDB
```

Two independent applications live in one repository and deploy separately to Vercel. There is no shared package: types are duplicated by hand.

| | Backend | Frontend |
|---|---|---|
| Framework | Express 5, ES modules | Next.js 16 App Router, React 19 |
| Data / state | MongoDB through Mongoose 8 | Redux Toolkit (manager), local component state (courier) |
| Auth | `jsonwebtoken`, `bcryptjs` | JWT in `localStorage` |

### 1.2 Tenancy

- One `Restaurant` document is one tenant, identified by its unique `subdomain`.
- There is **no branch entity**. Couriers and orders point directly to a restaurant.
- `Restaurant.hasDeliverySystem` (default `false`) turns the whole feature on or off.
- `Restaurant.subscription.status` must be `trial` or `active`, for managers and couriers alike.

### 1.3 Request pipeline

From `BE/app.js` (lines 67-84), in registration order:

```js
app.post('/api/orders', orderRoutes);
app.use('/api/orders', subdomainMiddleware, checkSubscriptionStatus, requireActiveSubscription, orderRoutes);

app.use('/api/delivery', publicDeliveryRoutes);           // login, exists, set-password
app.use('/api/delivery', subdomainMiddleware, authenticate,
        checkSubscriptionStatus, requireActiveSubscription, deliveryRoutes);

app.use('/api/invoices', invoiceRoutes);                  // no authentication
```

Things to know:

1. **Every mount also exists under `/:subdomain/api/...`**, but `subdomainMiddleware` reads only `req.query.subdomain`. The query parameter is required either way.
2. **The token decides the tenant.** `subdomainMiddleware` sets `req.restaurant` from the query, then `authenticate` overwrites it from the token.
3. **`app.post('/api/orders', orderRoutes)` has no effect.** `app.post` does not strip the mount path, so the router's `POST /` never matches there and creation is handled by the next line. Confirmed with an isolated Express app using the same mounting pattern. As a result, order creation does require `?subdomain=` and an active subscription.

### 1.4 Middleware

| File | Export | Behaviour |
|---|---|---|
| `BE/src/middleware/subdomain.js` | `subdomainMiddleware` | Looks up the restaurant from `?subdomain=`, through a 30-second in-memory cache (`BE/src/utils/restaurantCache.js`). 404 if not found |
| `BE/src/middleware/auth.js` | `authenticate` | Verifies the JWT, loads the identity by role ([3.5](#35-how-the-backend-recognises-roles)) |
| `BE/src/middleware/restaurantAuth.js` | `authenticateRestaurantToken` | Used for users, meals, categories, backup. **Also accepts courier tokens** |
| `BE/src/middleware/subscriptionCheck.js` | `checkSubscriptionStatus`, `requireActiveSubscription` | Expires finished trials; 403 unless `trial` or `active` |
| `BE/src/middleware/deliveryCheck.js` | `requireDeliveryEnabled` | 403 unless `hasDeliverySystem` |
| `BE/src/middleware/rateLimiter.js` | `authRateLimiter`, `orderCreationRateLimiter` | 10 per 15 min; 20 per 10 min. In-memory, per server instance |
| `BE/src/middleware/validation.js` | `validate`, `schemas` | Joi. **Not used on any delivery or order route** |

### 1.5 Backend files

| File | Responsibility |
|---|---|
| `BE/app.js` | CORS, mounts, middleware order |
| `BE/src/routes/delivery.public.routes.js` | Courier login, exists, set-password |
| `BE/src/routes/delivery.routes.js` | Courier CRUD, courier orders, status, cash, nearest search |
| `BE/src/routes/order.routes.js` | Order creation and manager order endpoints |
| `BE/src/routes/restaurant.routes.js` | Delivery on/off toggle and delivery settings |
| `BE/src/routes/invoice.routes.js` | Invoices |
| `BE/src/controllers/delivery.controller.js`, `order.controller.js` | HTTP layer: read the request, shape the response, map errors |
| `BE/src/services/delivery.service.js` | Courier business logic, including authentication |
| `BE/src/services/order.service.js` | Orders, assignment, statuses, cash settlement |
| `BE/src/services/httpError.js` | `HttpError(status, body)`, thrown by services and mapped by controllers |
| `BE/src/models/DeliveryPerson.js`, `Order.js`, `Restaurant.js`, `Invoice.js`, `Counter.js` | Schemas |
| `BE/DELIVERY_SYSTEM.md` | Older documentation. **Outdated**: some paths lack the `/manage` prefix |

> Do not run `BE/seeder.js` (`npm run seed`) or `BE/delete.js` (`npm run delete`) against real data. `delete.js` deletes all orders.

### 1.6 Frontend files

**Manager side**

| File | Responsibility |
|---|---|
| `FE/app/[subdomain]/dashboard/delivery/page.tsx` | Courier list, create and edit forms, login link |
| `FE/app/[subdomain]/dashboard/delivery/settings/page.tsx` | Delivery settings |
| `FE/app/[subdomain]/dashboard/delivery/stats/page.tsx` | Statistics |
| `FE/app/[subdomain]/dashboard/delivery/find-nearest/page.tsx` | Nearest courier search |
| `FE/app/[subdomain]/dashboard/orders/page.tsx` | Orders, assignment, cash confirmation, sound |
| `FE/components/orders/AssignDeliveryModal.tsx` | Courier picker |
| `FE/components/orders/OrderCard.tsx`, `OrderDetailsModal.tsx` | Order display, status buttons, timeline |
| `FE/components/orders/CashHandoverPendingPanel.tsx` | Confirms cash received from couriers |
| `FE/components/orders/QuickOrderModal.tsx` | Manual order entry |
| `FE/components/DeliverySystemToggle.tsx` | Feature on/off |
| `FE/store/deliverySlice.ts`, `FE/store/orderSlice.ts` | Redux state and thunks |

**Courier side**

| File | Responsibility |
|---|---|
| `FE/app/[subdomain]/delivery-person/layout.tsx` | Courier `<head>`, manifest link |
| `FE/app/[subdomain]/delivery-person/login/page.tsx` | Login and first-time password |
| `FE/app/[subdomain]/delivery-person/dashboard/page.tsx` | The whole courier app |
| `FE/app/[subdomain]/delivery-person/manifest.json/route.ts` | Courier PWA manifest |
| `FE/components/delivery/dashboard/*` | `HeaderSection`, `StatsCards`, `ActiveOrdersList`, `OrdersModal`, `OrderDetailModal`, `LocationModal`, `InfoModal`, `CashSummaryCard`, `PendingHandoverCard`, `CashConfirmModal`, `ErrorAlert` |
| `FE/services/autoLocationService.ts` | Location updates every 5 minutes |

**Shared**

| File | Responsibility |
|---|---|
| `FE/utils/api.ts` | Axios instance: token choice, tenant parameter, 401 handling |
| `FE/services/deliveryService.ts`, `orderService.ts`, `restaurantService.ts` | One function per endpoint |
| `FE/components/delivery/DeliveryMap.tsx`, `FE/components/MapPicker.tsx` | Leaflet maps |
| `FE/app/AppShell.tsx` | Hides the site navbar on `/delivery-person/` paths |

**No importer found (likely dead code):** `FE/components/delivery/DeliveryPersonCard.tsx`, `DeliveryStats.tsx`, `OrderCard.tsx`.

### 1.7 How the frontend picks token and tenant

`FE/utils/api.ts`:

- **Token:** on a path containing `/delivery-person/`, use `deliveryPersonToken`. Otherwise use `token`, falling back to `deliveryPersonToken`.
- **Tenant:** for URLs containing `/delivery/` or `/orders`, add `?subdomain=` from the first path segment, then the hostname, then `localStorage`.
- **Public orders:** the `Authorization` header is removed from `POST /orders`.
- **Any 401:** remove `token` and `user`, then navigate to `/login`. This is wrong for couriers ([3.7](#37-known-authentication-problems)).

---

## 2. Creating a delivery employee

**Status: ✅ Implemented**, with weak validation.

### 2.1 Form

`FE/app/[subdomain]/dashboard/delivery/page.tsx`, "إضافة مندوب جديد" modal. State is plain `useState`; there is no form library.

| Requirement | Field | Input | Required in UI | Required by backend |
|---|---|---|---|---|
| Full name | `name` | text | Yes | Yes (Mongoose) |
| Phone number | `phone` | tel | Yes | Yes (Mongoose) |
| Email | `email` | email | Yes | Yes (Mongoose) |
| Vehicle type | `vehicleType` | select: `bike`, `motorcycle`, `car`, `walking` | Default `bike` | Enum |
| Vehicle number | `vehicleNumber` | text | No | No |
| National ID | `idNumber` | text | No | No |
| Emergency contact name | `emergencyContact.name` | text | No | No |
| Emergency contact phone | `emergencyContact.phone` | tel | No | No |

Validation is only the HTML `required` attribute and the browser's email check. **There is no phone format check anywhere.** Phone numbers are not normalised either, so `0100...` and `+20100...` are different couriers, and the courier must type the exact stored form to log in.

### 2.2 Request and response

`POST /api/delivery/persons?subdomain=demo` with a manager token:

```json
{
  "name": "Example Courier",
  "phone": "01000000000",
  "email": "courier@example.com",
  "vehicleType": "motorcycle",
  "vehicleNumber": "ABC 123",
  "idNumber": "00000000000000",
  "emergencyContact": { "name": "Example Contact", "phone": "01100000000" }
}
```

`201`:

```json
{
  "message": "Delivery person created successfully",
  "deliveryPerson": {
    "id": "665000000000000000000001",
    "name": "Example Courier",
    "phone": "01000000000",
    "email": "courier@example.com",
    "vehicleType": "motorcycle",
    "isAvailable": true
  }
}
```

| Status | When | Body |
|---|---|---|
| 400 | Phone **or** email already used in this restaurant | `{"message":"Delivery person with this phone or email already exists"}` |
| 400 | Optional `password` shorter than 6 | Arabic message |
| 403 | Delivery disabled, or subscription inactive | [10.1](#101-conventions) |
| 500 | Missing `name`, `phone` or `email`; invalid `vehicleType` | `{"message":"Error creating delivery person","error":"..."}` |

Validation failures return 500 because there is no validation layer. A missing email fails on `email.toLowerCase()`.

### 2.3 What the backend does

`createDeliveryPerson`, `BE/src/services/delivery.service.js:26`:

1. Checks the restaurant and `hasDeliverySystem`.
2. If a `password` was sent, hashes it with bcrypt (cost 10). **The UI never sends one**, so new couriers have no password.
3. Looks for the same phone or email within this restaurant.
4. Creates the document with `restaurant` from the token and location `{lat: 0, lng: 0, address: "Location not set"}`.

| Question | Answer |
|---|---|
| Is a password generated? | No. The courier sets one at first login |
| Is an email or SMS sent? | No. There is no mail or SMS code in the project |
| How does the courier get the URL? | The manager copies it from the delivery page and shares it manually |
| Is the duplicate check safe? | Not fully. It is an application-level query with **no unique index**, so two simultaneous requests can both succeed |
| Same courier in two restaurants? | Allowed, as two independent accounts |
| How is the role assigned? | It is not stored. `role: "deliveryperson"` exists only inside the JWT |
| Tenant association | `DeliveryPerson.restaurant` |
| Branch association | ❌ Does not exist |

### 2.4 Edit, disable, delete

| Action | Endpoint | Behaviour |
|---|---|---|
| Edit | `PATCH /api/delivery/persons/:id` | Accepts `name`, `phone`, `email`, `vehicleType`, `vehicleNumber`, `idNumber`, `licenseNumber`, `emergencyContact`, `paymentMethod`, `location`. **No duplicate check** |
| Toggle available / online | `PATCH /api/delivery/persons/:id/status` | Badges on the courier card |
| Disable account | ❌ | An unavailable courier can still log in and work |
| Delete | `DELETE /api/delivery/persons/:id` | Permanent. Orders keep a dangling `assignedTo`. The courier's token gets 404 on delivery and order endpoints, but **keeps working on some others** until it expires ([3.4](#34-password-and-token-details)) |

The edit form also sends `isAvailable` and `isOnline`, but the backend ignores them on this endpoint.

> **Bug: only 10 couriers are visible.** The manager pages call `fetchRestaurantDeliveryPersons()` without a `limit`, and the backend defaults to 10 with no pagination UI. A restaurant with more than 10 couriers sees only the 10 newest, in the list, the filter, the counters **and the assignment modal**.

---

## 3. Authentication

### 3.1 Expected versus actual

| Expected | Actual |
|---|---|
| Dedicated courier URL | ✅ `/{sub}/delivery-person/login` |
| First login by phone, then create password | 🟡 Yes, but phone **or email**, and nothing proves ownership of the phone |
| Later: phone and password | ✅ Phone or email, and password |
| Redirect to courier dashboard | ✅ |

### 3.2 Flow

`FE/app/[subdomain]/delivery-person/login/page.tsx` is a small state machine: `identifier` → `setPassword` or `login` → dashboard.

```
Courier enters phone or email
   |
   v
POST /api/delivery/persons/exists
   |-- exists: false ----------------------> "courier not found"
   |-- exists: true, hasPassword: false ---> set password (min 6, typed twice)
   |                                           POST /api/delivery/persons/set-password -> token
   |-- exists: true, hasPassword: true ----> password
                                               POST /api/delivery/persons/login -> token
   |
   v
localStorage.deliveryPersonToken = token -> /{sub}/delivery-person/dashboard
```

A courier who already has a token still sees the login form; there is no automatic redirect.

### 3.3 Endpoints

All three are public, limited by `authRateLimiter`, and accept `subdomain` **or** `restaurantId` in the body.

**`POST /api/delivery/persons/exists`**

```json
{ "identifier": "01000000000", "subdomain": "demo" }
```

Returns `{"exists": false}` or `{"exists": true, "hasPassword": false}`.

**`POST /api/delivery/persons/set-password`**

```json
{ "identifier": "01000000000", "subdomain": "demo", "password": "example-password" }
```

Returns `{"message": "تم تعيين كلمة المرور بنجاح!", "token": "<jwt>"}`. Fails with 400 if a password already exists or is shorter than 6 characters, and 404 if the restaurant or courier is not found.

**`POST /api/delivery/persons/login`**

```json
{ "identifier": "01000000000", "subdomain": "demo", "password": "example-password" }
```

```json
{
  "deliveryPerson": {
    "id": "665000000000000000000001",
    "name": "Example Courier",
    "phone": "01000000000",
    "email": "courier@example.com",
    "vehicleType": "motorcycle"
  },
  "token": "<jwt>"
}
```

| Status | When |
|---|---|
| 400 | No `subdomain` or `restaurantId`; or no password set yet |
| 401 | Wrong password |
| 404 | Restaurant or courier not found |
| 429 | More than 10 attempts in 15 minutes |

The limit counts per IP across **all** auth endpoints. One login uses two requests (`exists` and `login`), so couriers sharing the restaurant's Wi-Fi can block each other after about five logins.

### 3.4 Password and token details

| Topic | Implementation |
|---|---|
| Hashing | `bcryptjs`, cost 10 |
| Password rule | At least 6 characters |
| Token | JWT signed with `JWT_SECRET`, expires in **2 days** |
| Claims | `{ id, restaurant, role: "deliveryperson" }` |
| Refresh token | ❌ |
| Storage | `localStorage.deliveryPersonToken` |
| Logout | Client only: stops location tracking, removes the token, goes to login. Does not set `isOnline` to `false` |
| Revocation | ❌ There is no mechanism. `authenticate` looks the courier up, so a deleted courier gets 404. `authenticateRestaurantToken` **does not**: it only reads `restaurant` from the token. A deleted courier can therefore still use endpoints protected by it alone, such as backup export and import, until the token expires |
| Password reset | ❌ The practical workaround is to delete and recreate the courier, which breaks the link to their orders |
| Phone verification | ❌ |

### 3.5 How the backend recognises roles

`authenticate` in `BE/src/middleware/auth.js`:

| Token `role` | Result |
|---|---|
| Missing, or `restaurant` | `req.restaurant` = restaurant with `decoded.id`. **If not found, falls back to the restaurant in `?subdomain=`** |
| `deliveryperson` | `req.deliveryPerson` and `req.restaurant` |
| Anything else | `req.user`, and `req.restaurant = null` |

This identifies the caller, but nothing afterwards checks the role. See [11.1](#111-findings).

| Token | Claims | Lifetime |
|---|---|---|
| Manager | `{ id, subdomain }`, no role | 30 days |
| Courier | `{ id, restaurant, role }` | 2 days |
| Customer | `{ id, role }` | 24 hours |

### 3.6 Auth errors

| Status | Message |
|---|---|
| 401 | `No token, authorization denied` / `Invalid token` / `Token expired` / `Token is not valid` |
| 403 | `Restaurant account is deactivated` |
| 404 | `Delivery person not found` / `Restaurant not found` / `User not found` |

### 3.7 Known authentication problems

1. **A wrong password throws the courier off the login page.** The backend answers 401, and the axios interceptor sends the browser to `/login`. No such page exists for couriers: the path matches the `[subdomain]` route, with "login" treated as a restaurant name.
2. **Expired tokens do the same.** `deliveryPersonToken` is not removed, so the dashboard guard still passes on the next visit.
3. **Accounts can be claimed by a stranger** before the courier's first login ([11.1](#111-findings), S3).

---

## 4. Routes and access restrictions

### 4.1 Routes

| Route | File | Purpose |
|---|---|---|
| `/{sub}/delivery-person/login` | `login/page.tsx` | Login and first password |
| `/{sub}/delivery-person/dashboard` | `dashboard/page.tsx` | Everything else, in one page with modals |
| `/{sub}/delivery-person/manifest.json` | `manifest.json/route.ts` | PWA manifest |
| `/{sub}/delivery-person` | none | No page exists here |

**Isolation is by route prefix**, not by a separate domain or app. `FE/next.config.ts` has a host rewrite for `*.tag-menu.vercel.app`, but its destination is the literal text `/[subdomain]/:path*`; the captured name is not inserted. The compiled `routes-manifest.json` contains the same literal. Host-based tenants probably do not work (❔). The backend CORS list also omits those hosts.

### 4.2 Who is stopped, and where

There is **no `middleware.ts` or `proxy.ts`**, so there is no server-side route protection at all.

| Scenario | Actual result |
|---|---|
| Visitor without a token opens the courier dashboard | Client `useEffect` redirects to courier login |
| Courier with an **expired** token | Page renders, API returns 401, browser goes to `/login` |
| Logged-in courier opens the login page | No redirect |
| Manager opens the courier dashboard | Redirected to courier login, unless the browser also holds a courier token |
| Courier opens `/{sub}/dashboard/...` | **No route guard.** Delivery and order pages show "delivery not enabled" only because Redux has no restaurant |
| Courier calls manager APIs directly | **Allowed** |

The courier guard, simplified from `dashboard/page.tsx:71`:

```ts
const token = localStorage.getItem('deliveryPersonToken');
if (!token) {
  router.replace(`/${subdomain}/delivery-person/login`);
  return;
}
// The payload is decoded without verification, only to read the courier id
const payload = JSON.parse(atob(token.split('.')[1]));
setDeliveryPersonId(payload.id);
```

It checks presence only: not expiry, role, or whether the token belongs to the restaurant in the URL. Tokens are not separated by tenant, so logging in to a second restaurant replaces the first session.

### 4.3 Layout differences

- `FE/app/AppShell.tsx` hides the navbar, social icons and scroll button on `/delivery-person/` paths.
- The courier layout renders its own `<html>`, `<head>` and `<body>`, nested inside the root and tenant layouts, which also render them. This is invalid in the App Router. Do not copy it.
- The tenant layout's install button still appears on courier pages.

---

## 5. PWA

### 5.1 Status

| Item | Status |
|---|---|
| Per-restaurant courier manifest | ✅ |
| Home-screen install, Android and iOS instructions | ✅ in code, ❔ on devices |
| Service worker running | 🟡 Probably not registered |
| Offline page | ❌ |
| Push | ❌ |
| Update prompt | ❌ |

### 5.2 Manifest

`FE/app/[subdomain]/delivery-person/manifest.json/route.ts` fetches the restaurant, then returns:

| Field | Value |
|---|---|
| `name`, `short_name` | `{restaurant name} - مندوب`, or `Delivery - {sub}` |
| `id` | `/{sub}/delivery-person/dashboard` |
| `start_url` | `/{sub}/delivery-person/dashboard?from=pwa` |
| `scope` | `/{sub}/delivery-person/` |
| `display` | `standalone` |
| `theme_color`, `background_color` | `#222222`, `#ffffff` |
| `icons` | Restaurant logo, or `/{sub}/icon/192` and `/{sub}/icon/512` |
| `launch_handler` | `navigate-existing` |

The logo is declared as both 192x192 and 512x512 PNG whatever its real size or format. The generated icons (`FE/app/[subdomain]/icon/[size]/route.ts`, using `sharp`) are safer.

### 5.3 Separation from the main PWA

| | Main | Courier |
|---|---|---|
| Manifest | `/{sub}/manifest.json` | `/{sub}/delivery-person/manifest.json` |
| `id` | `/{sub}/` | `/{sub}/delivery-person/dashboard` |
| `scope` | `/{sub}/` | `/{sub}/delivery-person/` |

- Different `id` values make them two installable apps.
- The main scope **contains** the courier scope, so the separation is one-way.
- The tenant layout adds the main manifest link to every page. The courier layout removes it with an inline script, which is fragile. In Project B, output the right manifest per route group using Next.js metadata.

### 5.4 Service worker

`FE/next.config.ts` uses `next-pwa` 5.6 (`register: true`, `skipWaiting: true`, disabled outside production) and generates `FE/public/sw.js`, which is committed.

**It is probably never registered.** `next-pwa` adds its registration code to the Pages Router entry `main.js`. In the existing local build, that code is only in `static/chunks/main-*.js`, while `rootMainFiles` and all six prerendered App Router pages checked load `main-app-*.js`. The source has no manual `serviceWorker.register()` call. Confirm in browser developer tools under Application → Service Workers.

If it is registered, note that:

- One worker covers the whole site; there is no courier-specific worker.
- Cross-origin GET requests use `NetworkFirst` with a one-hour cache. That would include **authenticated API responses containing customer data**, which would stay on the device after logout.
- There are no `push`, `notificationclick` or `sync` handlers.

### 5.5 Installation

`FE/app/[subdomain]/InstallPWAButton.tsx`:

- **Android:** captures `beforeinstallprompt` and shows a button.
- **iOS:** shows "Add to Home Screen" instructions.
- Because it lives in the tenant layout, it also appears on courier pages, where the active manifest should be the courier one (❔).

After installation the app opens the dashboard. The session is whatever is in `localStorage`, so the courier logs in again at least every two days. On iOS, an installed app may not share storage with Safari, so expect a login after installing (platform behaviour, not checked here).

### 5.6 What Project B needs

1. A manifest for the courier area with its own `id`, `scope` and `start_url`.
2. Properly sized 192 and 512 icons, a maskable icon, and a 180 Apple icon.
3. A service worker that is **explicitly registered**, scoped to the courier path.
4. Network-only handling for authenticated API calls, plus a simple offline page.
5. `push` and `notificationclick` handlers.
6. A visible "new version available" action.
7. HTTPS.

---

## 6. Orders management

### 6.1 Where orders come from

| Source | File |
|---|---|
| Customer checkout | `FE/components/OrderCompletionPage.tsx` |
| Manager quick order | `FE/components/orders/QuickOrderModal.tsx` |

Both call the public `POST /api/orders`. The server calculates prices, the delivery fee and the total. Two caveats: **variant and add-on prices come from the client**, and an active meal discount is not applied because the server uses `meal.price`.

A quick order without a chosen location is stored at `(0, 0)`, so the courier's map and directions are wrong. New couriers also start at `(0, 0)`, so distance matching can pair the two incorrectly.

### 6.2 A: Manual assignment

**UI flow** (`FE/app/[subdomain]/dashboard/orders/page.tsx`)

1. An order with status `ready` and no courier shows "🚚 تعيين" on its card.
2. `AssignDeliveryModal` lists couriers with `isAvailable`, excluding the current one.
3. Clicking a courier assigns immediately, with no confirmation.

**API:** `PATCH /api/orders/manage/:orderId/assign?subdomain=demo`

```json
{ "deliveryPersonId": "665000000000000000000001" }
```

**Logic** (`assignDeliveryPerson`, `BE/src/services/order.service.js:341`)

| Check | Result |
|---|---|
| Order belongs to the restaurant | 404 `Order not found` |
| Courier belongs to the restaurant | 404 `Delivery person not found` |
| `isAvailable` is true | 400 `Delivery person is not available` |
| Courier is online | **Not checked** |
| Order status allows assignment | **Not checked**: delivered or cancelled orders can be reassigned and become `assigned` again |

**Fields written**

| Field | Value |
|---|---|
| `assignedTo` | Courier id |
| `status` | `assigned` |
| `assignedAt`, `deliveryTime` | Now |
| `estimatedDeliveryTime` | Now + `deliverySettings.estimatedDeliveryTime` (default 30 minutes) |

The courier's `isAvailable` is not changed, so one courier can hold several orders.

| Question | Answer |
|---|---|
| Unavailable courier | Hidden in the UI and rejected by the API |
| Disabled courier | The concept does not exist |
| Courier from another branch | No branches. Another restaurant's courier gives 404 |
| Reassignment | Same endpoint, from "تغيير المندوب" in order details |
| Is reassignment recorded? | **No.** The old courier, reason and time are lost |
| Is anyone notified? | No. The order appears or disappears at the next poll |

> **Reassignment and cash:** cash queries use the current `assignedTo`. If an order is reassigned after its cash was collected, the money appears under the **new** courier. `cashCollection.collectedBy` keeps the original courier, but no query uses it.

> **Bug: the first assignment from the details modal does not open.** For `ready` orders the button calls `onAssignDelivery()` and then `onClose()`, which clears `selectedOrder`. `AssignDeliveryModal` returns nothing when `order` is null. The button on the card works. (From reading the code; not run in a browser.)

### 6.3 Automatic assignment

`updateOrderStatus` in `BE/src/services/order.service.js:223`. When an order becomes `ready`, has no courier, and `autoAssignDelivery` is on:

1. Load couriers of this restaurant that are both available **and** online (at most 500).
2. Calculate Haversine distance in JavaScript.
3. Keep those within `maxDeliveryDistance` (default 10 km) and take the nearest.
4. Assign as above. If nobody matches, the order stays `ready`.

Distance is measured **from the customer**, not from the restaurant where the food is picked up.

### 6.4 B: Courier dashboard

One page, `FE/app/[subdomain]/delivery-person/dashboard/page.tsx`.

| Requirement | Status | Detail |
|---|---|---|
| Available (unassigned) orders to claim | ❌ | Couriers only see orders assigned to them |
| Assigned and active orders | ✅ | Statuses `assigned`, `delivering`, `ready`, `confirmed`, `preparing`; nearest first |
| Completed and cancelled orders | ✅ | "طلباتي" modal with a status filter |
| Order details | ✅ | `OrderDetailModal.tsx` |
| Customer name and phone | ✅ | Phone is a `tel:` link |
| Address | ✅ | Typed address, plus one reverse-geocoded from coordinates |
| Map and directions | ✅ | Leaflet map; a button opens Google Maps directions |
| Products, quantities, variants, add-ons | ✅ | |
| Subtotal, fee, total, payment method | ✅ | Currency is fixed to "ج.م" here, ignoring the restaurant's currency |
| Order notes, item instructions | ❌ | `notes` and `specialInstructions` are returned by the API but **never shown to the courier** |
| Restaurant delivery instructions | ❌ | The API returns `deliveryInstructions` and the settings page promises couriers will see it, but the courier UI never uses it |
| Cash held, cash awaiting confirmation | ✅ | |

**Data loading**

| Data | Endpoint | When |
|---|---|---|
| Orders | `GET /delivery/persons/:id/orders?page=1&limit=50` | On load, then every 60 s |
| Statistics | `GET /delivery/persons/:id/stats` | Every 60 s |
| Cash held | `GET /delivery/orders/cash-summary` | Every 60 s |
| Pending handovers | `GET /delivery/orders/cash-handover-pending` | Every 60 s |
| Own profile | `GET /delivery/persons?page=1&limit=200` | On load |

There is **no "my profile" endpoint**. The app downloads every courier in the restaurant and picks its own record, which exposes everyone's sensitive data ([11.1](#111-findings), S2).

Only the 50 newest orders load, with no further pages.

### 6.5 Location

- On opening the dashboard, the browser asks for location permission and a modal asks the courier to confirm the position.
- `FE/services/autoLocationService.ts` sends the position immediately and every 5 minutes, using `PATCH /delivery/persons/:id/status` with `isOnline: true`.
- It stops when the page closes. No background tracking.
- **Nothing ever sets `isOnline` back to `false`** except the manager's badge, so "online" is unreliable.

---

## 7. Status workflow

### 7.1 Statuses

Defined in `BE/src/models/Order.js`:

`pending` · `confirmed` · `preparing` · `ready` · `assigned` · `delivering` · `delivered` · `cancelled`

There is no separate delivery status: kitchen and delivery share one field. "Accepted by courier", "picked up", "failed" and "returned" do not exist.

### 7.2 Flow as shown in the UI

```
pending -> confirmed -> preparing -> ready -> assigned -> delivering -> delivered
   \___________________________ manager ____________/ \______ courier ______/

cancelled: courier only, from any active order (the manager UI has no cancel button)
```

### 7.3 Each transition

| To | Who | UI | Endpoint | Database changes |
|---|---|---|---|---|
| `pending` | Customer or manager | Checkout, quick order | `POST /orders` | Order created, `estimatedDeliveryTime` |
| `confirmed` | Manager | "تأكيد" | `PATCH /orders/manage/:id/status` | `confirmedAt` |
| `preparing` | Manager | "تحضير" | same | `preparingAt` |
| `ready` | Manager | "جاهز" | same | `readyAt`; may trigger auto-assign |
| `assigned` | Manager or system | "تعيين" | `PATCH /orders/manage/:id/assign` | [6.2](#62-a-manual-assignment) |
| `delivering` | Courier | "بدء التوصيل" | `PATCH /delivery/orders/:id/status` | `deliveryTime` = now (**`deliveringAt` is not set**) |
| `delivered` | Courier | "تم التوصيل" | same | `actualDeliveryTime`, cash `collected`, courier stats |
| `delivered` | Manager | "تم التوصيل" | `PATCH /orders/manage/:id/status` | `actualDeliveryTime`, courier stats. **Cash not checked** |
| `cancelled` | Courier | "إلغاء" (no confirmation, no reason) | `PATCH /delivery/orders/:id/status` | Status only |

For every transition:

- **Customer notification:** none.
- **Manager dashboard:** updates at the next 60-second refresh.
- **Actor:** not recorded. Only the time is stored.

After the status call, the courier app makes a **second request** setting `isAvailable` to `false` on `delivering` and `true` on `delivered` or `cancelled`. If it fails, availability is wrong. A courier with several orders becomes available after finishing the first.

### 7.4 Rules enforced by the server

Only two, both in `updateOrderStatusFromDelivery` (`BE/src/services/delivery.service.js:197`):

1. **Delivering before delivered**, when `requireDeliveryConfirmation` is on (default):
   ```json
   { "message": "Order must be marked as delivering before it can be confirmed as delivered", "currentStatus": "assigned" }
   ```
2. **Cash must be confirmed.** Without `confirmCashCollected: true`, a cash order returns 400:
   ```json
   { "message": "Cash must be collected from the customer before this order can be marked as delivered", "code": "CASH_NOT_COLLECTED", "amountToCollect": 150 }
   ```
   The app then shows `CashConfirmModal` and repeats the call with the flag.

Everything else is allowed. Through the API a courier can move a delivered order back to `pending`, and a manager can jump from `pending` to `delivered`. An unknown status gives 500, not 400.

### 7.5 Timeline

There is no event collection. `OrderDetailsModal.tsx` builds a timeline from the timestamps on the order. Consequences:

- Repeating a status overwrites its earlier time.
- Cancellation has no timestamp.
- "Delivery started" stays empty for normal courier deliveries, because `deliveringAt` is only set by the manager endpoint.
- `deliveryTime` means "assigned" after assignment, then "started" after the courier begins.

### 7.6 Cash workflow

Tracked in `order.cashCollection`, separately from the order status:

```
pending --collect--> collected --submit_handover--> handover_pending --confirm--> handed_over
        (courier)               (courier)                            (manager)

not_applicable: non-cash orders, or orders cancelled by the manager while cash was pending
```

| Step | Endpoint | Records |
|---|---|---|
| Collected | `PATCH /delivery/orders/:id/cash-status` `{"action":"collect"}`, or during `delivered` | `collectedAt`, `collectedBy` |
| Handover reported | same, `{"action":"submit_handover"}`, or `PATCH /delivery/orders/cash-settlement` for all | `handoverSubmittedAt`, `handoverSubmittedBy` |
| Handover confirmed | `PATCH /orders/manage/:id/cash-status`, or `PATCH /orders/manage/cash-handover/confirm-all` | `handedOverAt`, `handedOverBy` |

This is the best-designed part of the feature and worth reusing: transitions are checked, courier identity comes only from the token, and bulk updates repeat the status filter at write time.

Gaps:

- A manager can mark a cash order delivered while cash is still `pending`.
- A courier cancelling leaves cash as `pending`, whereas a manager cancelling sets `not_applicable`.
- `handedOverBy` stores the restaurant, not a person.
- A courier token can call the "manager" confirmation endpoints.

### 7.7 External integrations

❌ None. No WooCommerce, webhooks, or status synchronisation.

---

## 8. Notifications and realtime

**There is no notification system**: no model, endpoint, read state, push or permission request. `createOrder` contains only a comment where a WebSocket notification could go.

| Event | What actually happens |
|---|---|
| New order | Manager's page polls every 60 s and plays `/notify.mp3` if there are more pending orders and sound is enabled |
| Assignment | Courier's page polls every 60 s and plays the sound |
| Reassignment | Appears in one list and vanishes from the other |
| Status change | Visible at the next poll |
| Customer updates | None |

| Page | Interval | Source |
|---|---|---|
| Manager orders | 60 s, paused while a modal is open | `FE/app/[subdomain]/dashboard/orders/page.tsx:214` |
| Manager couriers | 180 s | `FE/app/[subdomain]/dashboard/delivery/page.tsx:95` |
| Courier dashboard | 60 s | `FE/app/[subdomain]/delivery-person/dashboard/page.tsx:239` |

**Sound details**

- Browsers block audio until the user interacts. The courier page unlocks it on the first tap; the manager must press an enable button after each page load.
- The courier sound plays whenever the order list changes and at least one order is `assigned`, `ready`, `confirmed` or `preparing`. It is not specific to *new* orders.

**When the app is closed or in the background:** nothing is delivered. Background tabs may also have timers slowed or paused by the browser. **A courier with a locked phone will not learn about a new order.** This is the biggest functional gap to fix in Project B.

---

## 9. Database schema

MongoDB with Mongoose. All models below have `createdAt` and `updatedAt`, except `Counter`.

### 9.1 Relationships

```
Restaurant 1 --- * DeliveryPerson
Restaurant 1 --- * Order * --- 0..1 DeliveryPerson   (order.assignedTo)
Order      1 --- * items[] --- 1 Meal
Order      1 --- 0..1 Invoice
```

References are not enforced by the database.

### 9.2 `DeliveryPerson` (`BE/src/models/DeliveryPerson.js`)

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `name` | String | Yes | | trimmed |
| `phone` | String | Yes | | trimmed, not normalised |
| `email` | String | Yes | | lowercased |
| `password` | String | No | | bcrypt hash; **not excluded from queries** |
| `restaurant` | ObjectId → Restaurant | Yes | | tenant |
| `location.lat`, `location.lng` | Number | No | | |
| `location.address` | String | No | | |
| `location.lastUpdated` | Date | No | now | |
| `isAvailable` | Boolean | No | `true` | can be assigned |
| `isOnline` | Boolean | No | `false` | |
| `totalDeliveries`, `completedDeliveries` | Number | No | `0` | always the same value |
| `averageRating` | Number | No | `0` | |
| `totalEarnings` | Number | No | `0` | sum of delivery fees |
| `vehicleType` | `bike` \| `motorcycle` \| `car` \| `walking` | No | `bike` | |
| `vehicleNumber` | String | No | | |
| `paymentMethod` | `cash` \| `card` \| `both` | No | `cash` | |
| `idNumber` | String | No | | national ID, plain text |
| `licenseNumber` | String | No | | not in the UI |
| `emergencyContact` | `{ name, phone }` | No | | |

**Indexes:** `location` (2dsphere), `{restaurant, isAvailable}`, `{phone}`. **No unique index.** The geospatial index is declared on `{lat, lng, ...}` rather than GeoJSON and no query uses it.

**Fields that do not exist:** role, account status, branch, last login, push subscription, token version.

### 9.3 `Order` (`BE/src/models/Order.js`)

| Field | Type | Required | Default |
|---|---|---|---|
| `customerName`, `customerPhone`, `customerAddress` | String | Yes | |
| `customerLocation.lat`, `.lng` | Number | Yes | |
| `restaurant` | ObjectId → Restaurant | Yes | |
| `items[].meal` | ObjectId → Meal | Yes | |
| `items[].quantity` | Number, min 1 | Yes | |
| `items[].price` | Number | Yes | unit price including variant and add-ons |
| `items[].specialInstructions` | String | No | `''` |
| `items[].selectedVariant` | `{ _id, name: {en, ar}, price }` | No | |
| `items[].selectedAddons[]` | `{ _id, name: {en, ar}, price }` | No | |
| `subtotal`, `totalAmount` | Number | Yes | |
| `deliveryFee` | Number | No | `0` |
| `status` | enum ([7.1](#71-statuses)) | No | `pending` |
| `assignedTo` | ObjectId → DeliveryPerson | No | `null` |
| `deliveryTime`, `estimatedDeliveryTime`, `actualDeliveryTime` | Date | No | |
| `confirmedAt`, `preparingAt`, `readyAt`, `assignedAt`, `deliveringAt` | Date | No | |
| `rating` (1-5), `feedback` | Number, String | No | never written |
| `notes` | String | No | |
| `paymentMethod` | `cash` \| `card` \| `online` \| `bank_transfer` \| `instapay` \| `vodafone_cash` | No | `cash` |
| `cashCollection.status` | `not_applicable` \| `pending` \| `collected` \| `handover_pending` \| `handed_over` | No | computed |
| `cashCollection.collectedAt`, `handoverSubmittedAt`, `handedOverAt` | Date | No | `null` |
| `cashCollection.collectedBy`, `handoverSubmittedBy` | ObjectId → DeliveryPerson | No | `null` |
| `cashCollection.handedOverBy` | ObjectId → Restaurant | No | `null` |

`card` and `online` are kept for old orders; new orders reject them. **Virtual:** `amountToCollect` = `totalAmount` for cash orders, otherwise 0.

**Indexes:** `{restaurant, status}`, `{assignedTo, status}`, `{customerPhone}`, `{createdAt: -1}`.

There is no human-friendly order number; the UI shows the end of the `_id`.

### 9.4 `Restaurant`: delivery fields

| Field | Type | Default | Used? |
|---|---|---|---|
| `subdomain` | String, unique | | Tenant key |
| `active` | Boolean | `true` | Yes |
| `hasDeliverySystem` | Boolean | `false` | Yes |
| `subscription.status` | `trial` \| `active` \| `expired` | | Yes |
| `settings.deliverySettings.deliveryFee` | Number | `10` | Yes |
| `...freeDeliveryThreshold` | Number (0 disables) | `100` | Yes |
| `...estimatedDeliveryTime` | Number, minutes | `30` | Yes |
| `...maxDeliveryDistance` | Number, km | `10` | Courier search only; **customer orders beyond it are accepted** |
| `...autoAssignDelivery` | Boolean | `false` | Yes |
| `...requireDeliveryConfirmation` | Boolean | `true` | Yes |
| `...allowCustomerTracking` | Boolean | `true` | **No effect** |
| `...deliveryInstructions` | String, max 1000 | `''` | Returned by the API, never displayed |

### 9.5 `Invoice` and `Counter`

`Invoice` copies the order's customer, items and totals. It is unique per order, and `{restaurant, invoiceNumber}` is unique. `Counter` produces invoice numbers atomically with `$inc`.

### 9.6 Models that do not exist

Notification, order event, assignment history, branch, push subscription, refresh token, OTP.

---

## 10. Backend API reference

### 10.1 Conventions

- Base URL is `NEXT_PUBLIC_API_URL`, which must already include `/api`.
- Send `Authorization: Bearer <jwt>`.
- Send `?subdomain={sub}` on all `/api/delivery` (except the public ones, where it can be in the body) and `/api/orders` calls.
- **Auth** column: *Any tenant token* means a manager **or courier** token works. Intended use is noted where it differs.

**Errors common to protected endpoints**

| Status | Body |
|---|---|
| 401 | [3.6](#36-auth-errors) |
| 403 | `{"message":"This operation requires an active or trial subscription.","subscriptionStatus":"expired"}` |
| 403 | `{"message":"This operation requires delivery system to be enabled","hasDeliverySystem":false,"suggestion":"Please enable delivery system in restaurant settings"}` |
| 404 | `{"message":"Restaurant not found"}` |
| 500 | `{"message":"...","error":"<internal error text>"}`, including for malformed ids |

### 10.2 Courier authentication (public)

`BE/src/routes/delivery.public.routes.js`. Details in [3.3](#33-endpoints).

| Method and path | Purpose |
|---|---|
| `POST /api/delivery/persons/exists` | Does the account exist, and does it have a password? |
| `POST /api/delivery/persons/set-password` | Set the first password |
| `POST /api/delivery/persons/login` | Log in |

### 10.3 Couriers

`BE/src/routes/delivery.routes.js` → `delivery.controller.js` → `delivery.service.js`. Auth: any tenant token.

| Method and path | Intended for | Input | Success |
|---|---|---|---|
| `POST /api/delivery/persons` | Manager | [2.2](#22-request-and-response) | 201 |
| `GET /api/delivery/persons` | Manager | `?status=available\|online&page=1&limit=10` | `{ deliveryPersons, pagination }` |
| `PATCH /api/delivery/persons/:deliveryPersonId` | Manager, courier | Fields in [2.4](#24-edit-disable-delete) | `{ message, deliveryPerson }` |
| `PATCH /api/delivery/persons/:deliveryPersonId/status` | Both | `{ isAvailable?, isOnline?, location? }` | `{ message, deliveryPerson: { id, isAvailable, isOnline, location } }` |
| `DELETE /api/delivery/persons/:deliveryPersonId` | Manager | | `{ "message": "Delivery person deleted successfully!" }` |
| `GET /api/delivery/persons/:deliveryPersonId/orders` | Courier | `?status&page=1&limit=10` | Below |
| `GET /api/delivery/persons/:deliveryPersonId/stats` | Both | | Below |
| `POST /api/delivery/find-nearest` | Manager | `{ lat, lng, maxDistance? }` in metres | Below |
| `POST /api/delivery/fix-stats` | Manager | | `{ message, updatedCount, results }` |

All `:deliveryPersonId` routes return 404 `Delivery person not found` for ids outside the tenant.

> `GET /persons` and `PATCH /persons/:id` return the **complete document, including the password hash**, national ID and emergency contact.

**Courier orders**

```json
{
  "orders": [{
    "_id": "665000000000000000000010",
    "customerName": "Example Customer",
    "customerPhone": "01200000000",
    "customerAddress": "1 Example Street",
    "customerLocation": { "lat": 30.0444, "lng": 31.2357 },
    "items": [{ "meal": { "_id": "665000000000000000000020", "name": { "ar": "وجبة", "en": "Meal" }, "price": 70 }, "quantity": 2, "price": 70, "specialInstructions": "" }],
    "subtotal": 140,
    "deliveryFee": 10,
    "totalAmount": 150,
    "status": "assigned",
    "assignedTo": "665000000000000000000001",
    "paymentMethod": "cash",
    "cashCollection": { "status": "pending" },
    "amountToCollect": 150
  }],
  "deliveryPerson": { "id": "665000000000000000000001", "name": "Example Courier", "phone": "01000000000" },
  "pagination": { "current": 1, "pages": 1, "total": 1 },
  "deliveryInstructions": ""
}
```

(Shortened: other order fields are also returned.)

**Statistics**

```json
{
  "deliveryPerson": { "id": "665000000000000000000001", "name": "Example Courier", "phone": "01000000000", "isAvailable": true, "isOnline": true },
  "stats": { "totalOrders": 12, "completedOrders": 10, "pendingOrders": 1, "deliveringOrders": 1, "totalEarnings": 120, "averageRating": 0 }
}
```

This GET also **writes** the totals to the database, and counts fees from all assigned orders. The delivery endpoint counts delivered orders only, so `totalEarnings` changes depending on which ran last.

**Nearest couriers**

```json
{ "deliveryPersons": [{ "id": "665000000000000000000001", "name": "Example Courier", "phone": "01000000000", "vehicleType": "motorcycle", "distance": 850, "location": { "lat": 30.05, "lng": 31.23, "lastUpdated": "2025-01-01T10:00:00.000Z" } }] }
```

At most 5 results, available and online only. 400 `Invalid coordinates` for bad input.

### 10.4 Courier order actions

| Method and path | Auth | Input | Success |
|---|---|---|---|
| `PATCH /api/delivery/orders/:orderId/status` | Any tenant token | Below | `{ message, order }` |
| `PATCH /api/delivery/orders/:orderId/cash-status` | **Courier only** | `{ "action": "collect" \| "submit_handover" }` | `{ message, order }` |
| `GET /api/delivery/orders/cash-summary` | **Courier only** | | `{ totalOutstanding, count, orders }` |
| `GET /api/delivery/orders/cash-handover-pending` | **Courier only** | | `{ totalPending, count, orders }` |
| `PATCH /api/delivery/orders/cash-settlement` | **Courier only** | | `{ message, totalSubmitted, ordersSubmitted, orders }` |

"Courier only" endpoints return 403 `This endpoint is only available to delivery-person accounts` for other tokens.

**Status request**

```json
{
  "status": "delivered",
  "deliveryPersonId": "665000000000000000000001",
  "location": { "lat": 30.05, "lng": 31.23, "address": "Example" },
  "confirmCashCollected": true
}
```

**Response**

```json
{
  "message": "Order status updated successfully",
  "order": {
    "id": "665000000000000000000010",
    "_id": "665000000000000000000010",
    "status": "delivered",
    "updatedAt": "2025-01-01T10:30:00.000Z",
    "paymentMethod": "cash",
    "cashCollection": { "status": "collected" },
    "amountToCollect": 150,
    "totalAmount": 150
  }
}
```

Errors: 400 as in [7.4](#74-rules-enforced-by-the-server); 404 `Order not found or not assigned to this delivery person`.

**Cash status errors:** 400 for an invalid action, a non-cash order, or a wrong current state (with `currentStatus`); 404 if not assigned to the caller.

### 10.5 Orders

`BE/src/routes/order.routes.js` → `order.controller.js` → `order.service.js`.

| Method and path | Auth | Input | Success |
|---|---|---|---|
| `POST /api/orders` | Public | Below | 201 |
| `GET /api/orders/manage` | Any tenant token | `?status&page=1&limit=10&startDate&endDate&deliveryPerson` | `{ orders, pagination }` |
| `GET /api/orders/manage/stats` | Any tenant token | `?period=today\|week\|month` | `{ period, stats }` |
| `GET /api/orders/manage/cash-settlement` | Any tenant token | | `{ totalOutstanding, byDeliveryPerson }` |
| `GET /api/orders/manage/:orderId` | Any tenant token | | `{ order }` |
| `PATCH /api/orders/manage/:orderId/status` | Any tenant token | `{ "status": "confirmed" }` | `{ message, order }` |
| `PATCH /api/orders/manage/:orderId/assign` | Any tenant token | `{ "deliveryPersonId": "..." }` | `{ message, order }` |
| `PATCH /api/orders/manage/:orderId/cash-status` | Any tenant token | | `{ message, order }` |
| `PATCH /api/orders/manage/cash-handover/confirm-all` | Any tenant token | `{ "deliveryPersonId"?: "..." }` | `{ message, totalConfirmed, ordersConfirmed, orders }` |
| `DELETE /api/orders/manage/:orderId` | Any tenant token | | `{ message }`; 400 if delivering or delivered |
| `POST /api/orders/manage/bulk-delete` | **None** | `{ "orderIds": ["..."] }` | `{ message, deletedCount, deletedOrderIds }` |

`stats` contains `totalOrders`, `totalRevenue`, `averageOrderValue`, `pendingOrders`, `deliveredOrders`.

**Create order request**

```json
{
  "customerName": "Example Customer",
  "customerPhone": "01200000000",
  "customerAddress": "1 Example Street",
  "customerLocation": { "lat": 30.0444, "lng": 31.2357 },
  "items": [{ "meal": "665000000000000000000020", "quantity": 2, "specialInstructions": "" }],
  "notes": "",
  "paymentMethod": "cash"
}
```

**Response**

```json
{
  "message": "Order created successfully",
  "order": { "id": "665000000000000000000010", "customerName": "Example Customer", "customerPhone": "01200000000", "totalAmount": 150, "status": "pending", "createdAt": "2025-01-01T10:00:00.000Z" }
}
```

Errors: 400 for an unknown meal or payment method, 403 if delivery is disabled, 429 when rate limited.

**Cash settlement summary**

```json
{
  "totalOutstanding": 150,
  "byDeliveryPerson": [{
    "deliveryPerson": { "id": "665000000000000000000001", "name": "Example Courier", "phone": "01000000000" },
    "totalOutstanding": 150,
    "submittedAt": "2025-01-01T12:00:00.000Z",
    "orders": [{ "id": "665000000000000000000010", "totalAmount": 150, "customerName": "Example Customer", "handoverSubmittedAt": "2025-01-01T12:00:00.000Z" }]
  }]
}
```

### 10.6 Settings and invoices

| Method and path | Auth | Purpose |
|---|---|---|
| `PUT /api/restaurants/delivery-system` | Any tenant token | `{ "hasDeliverySystem": true }` → `{ message, hasDeliverySystem }` |
| `GET /api/restaurants/profile` | Any tenant token | Includes `settings.deliverySettings` |
| `PUT /api/restaurants/profile` | Any tenant token | Multipart; `settings` is a JSON string containing `deliverySettings` |
| `GET /api/restaurants/subdomain/:subdomain` | Public | Used by manifests and layouts |
| `POST /api/invoices/generate/:orderId` | **None** | Create an invoice |
| `GET /api/invoices/by-order/:orderId`, `GET /api/invoices/:invoiceId` | **None** | Read an invoice |
| `GET /api/invoices` | **None** | List invoices of **all restaurants** |

### 10.7 Endpoints that do not exist

Password reset or change, logout, token refresh, "my profile", notifications, push subscription, claim or reject an order, assignment history, customer tracking, order rating.

---

## 11. Security and tenant isolation

### 11.1 Findings

These come from code review. No attack was run. **Items S1-S9 affect the live Project A and should be fixed there**, not only avoided in Project B.

| ID | Severity | Finding | Evidence |
|---|---|---|---|
| S1 | **Critical** | **Orders can be deleted without logging in.** `POST /api/orders/manage/bulk-delete` has no `authenticate`. An attacker needs a public subdomain name and order ids | `BE/src/routes/order.routes.js` |
| S2 | **Critical** | **No role checks.** A courier token can list, create, edit and delete couriers; read, assign, delete and change any order in the restaurant; confirm its own cash handover; change restaurant settings; and use the users, meals, categories and backup APIs. `GET /delivery/persons`, which the courier app calls normally, returns all couriers' **password hashes, national IDs and emergency contacts** | `BE/src/middleware/auth.js`, `restaurantAuth.js`, `BE/src/services/delivery.service.js:86` |
| S3 | **Critical** | **Account takeover before first login.** Anyone who knows a courier's phone or email and the restaurant's subdomain can set the password and receive a token. `exists` reveals which accounts are unclaimed. Combined with S2, this leads to control of the restaurant's data | `setDeliveryPassword`, `delivery.service.js:586` |
| S4 | **Critical** | **Invoices are public and not separated by tenant**, exposing customer names, phones, addresses and locations | `BE/app.js:83`, `BE/src/services/invoice.service.js` |
| S5 | **High** | **Courier impersonation.** The status endpoint uses `deliveryPersonId` from the body before the token's id. A courier can complete or cancel a colleague's order | `delivery.service.js:199` |
| S6 | **High** | **Query operator injection.** Request bodies are not type-checked. `restaurantId: {"$ne": null}` on the public auth endpoints would remove the tenant filter. Checked in memory: Mongoose keeps the operator. Not tested over HTTP | `delivery.service.js:522-586` |
| S7 | High | **Fallback JWT secret.** Verification uses `process.env.JWT_SECRET \|\| 'your_jwt_secret'`. If the variable is ever missing, anyone can forge tokens | `BE/src/middleware/auth.js` |
| S8 | High | **Tenant fallback.** A valid manager token whose restaurant no longer exists gives access to the restaurant named in `?subdomain=` | `BE/src/middleware/auth.js` |
| S9 | High | No account disabling or token revocation. **A deleted courier's token still works for up to 2 days** on endpoints that use only `authenticateRestaurantToken`, including `/:subdomain/api/backup`. No password reset either | `BE/src/middleware/restaurantAuth.js:45`, `BE/app.js:98` |
| S10 | Medium | Tokens in `localStorage` can be stolen by any XSS | `FE/utils/api.ts` |
| S11 | Medium | Client-supplied variant and add-on prices are trusted, and non-id meal values create new meals from a public endpoint | `BE/src/services/order.service.js:63-93` |
| S12 | Medium | Rate limits are per server instance, so they are weaker on serverless | `BE/src/middleware/rateLimiter.js` |
| S13 | Medium | No audit trail for assignment, status or cancellation | [7.5](#75-timeline) |
| S14 | Low | Internal error text is returned in 500 responses | Controllers |
| S15 | Low | Customer and courier coordinates are sent to the public Nominatim service | [12.3](#123-external-services) |

### 11.2 Direct answers

| Question | Answer |
|---|---|
| Can couriers see only their own orders? | In the UI, yes. Through the API, no |
| Can couriers reach another restaurant's orders? | Not through delivery or order endpoints: queries filter by `restaurant` from the token. **Yes through invoices (S4)** |
| How is isolation enforced? | By hand, adding `restaurant` to each query. There is no central mechanism, so one forgotten filter leaks data |
| Are API actions authorised by role? | No. The exceptions are the four courier cash endpoints, which require courier identity |
| Is customer data protected? | Couriers see customer data for their orders indefinitely, including after delivery |
| Are national ID and emergency contact protected? | No. Plain text, and returned to every courier |
| Can couriers change prices or customer details? | No endpoint edits these on an existing order. They can delete orders and change meal prices through S2 |

### 11.3 Done well

- Delivery and order queries consistently include the tenant.
- Cash endpoints take courier identity only from the token.
- Passwords are hashed with bcrypt.
- Order totals and delivery fees are calculated on the server.
- Editing a courier uses a whitelist, so `restaurant` and `password` cannot be changed.

---

## 12. Environment variables and dependencies

Names only. All example values are placeholders.

### 12.1 Variables

| Name | App | Purpose | Required | Example | Used in |
|---|---|---|---|---|---|
| `MONGO_URI` | BE | Database connection | Yes | `mongodb://localhost:27017/example` | Database setup |
| `JWT_SECRET` | BE | Signs all tokens | **Yes** (must not fall back) | `replace-with-long-random-value` | `auth.js`, `delivery.service.js` |
| `PORT` | BE | Local port | No | `5000` | `server.js` |
| `NODE_ENV` | Both | Environment mode | No | `production` | BE; `FE/next.config.ts` |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | BE | Images and logos | For uploads | `example` | Upload code |
| `MONGO_MAX_POOL_SIZE` | BE | Connection pool | No (5) | `5` | Database setup |
| `RESTAURANT_CACHE_TTL_MS` | BE | Tenant cache | No (30000) | `30000` | `restaurantCache.js` |
| `NEXT_PUBLIC_API_URL` | FE | API base, including `/api`. Public in the browser | Yes | `https://api.example.com/api` | `FE/utils/api.ts`, layouts, manifests |

There are no variables for push, maps, email, SMS or realtime, because those features do not exist.

CORS origins are written directly in `BE/app.js`, not configured.

### 12.2 Packages used by this feature

| Purpose | Package |
|---|---|
| Auth | `jsonwebtoken`, `bcryptjs` |
| Rate limiting | `express-rate-limit` |
| Database | `mongoose` |
| PWA | `next-pwa` 5.6 (webpack only, hence `next build --webpack`) |
| Icons | `sharp`, imported but **not a direct dependency** |
| HTTP, state | `axios`, `@reduxjs/toolkit`, `react-redux` |
| Notifications, realtime | None |

### 12.3 External services

| Service | Use | Notes |
|---|---|---|
| Leaflet 1.9.4 from unpkg | Maps | Loaded at runtime, with integrity hashes |
| OpenStreetMap tiles | Map images | Public servers have usage limits |
| Nominatim | Address lookup and search | Called from the browser with no key; intended for light use |
| Google Maps | Directions | Plain link, no API key |

---

## 13. Implementation guide for Project B

Project B's stack is not known, so this describes behaviour rather than specific code. It corrects the weaknesses found above.

### 13.0 What to reuse

| Reuse the idea | Change it |
|---|---|
| Couriers as a separate entity from users | Add account status, normalised phone, unique constraints |
| Phone, then set password at first login | Require a one-time code or invitation link |
| `/{tenant}/delivery` route area | Protect it on the server |
| Separate manifest with its own `id` and `scope` | Register the service worker explicitly |
| Cash state machine | Add confirming person; keep the money with the collecting courier |
| Fee, ETA and distance settings per tenant | Check distance when the order is placed |
| Routes → controllers → services | Add validation and role checks |
| Confirming cash as part of "delivered" | Keep |
| Nearest-courier suggestion | Use a geospatial query, ignore stale locations, consider pickup distance |

**Do not copy:** missing role checks, courier id from the request body, full courier objects in responses, `localStorage` tokens, public invoices, nested `<html>` layouts, polling as the only alert, and fetching all staff to show one profile.

**Decide before starting**

1. Does Project B have **branches**? If so, put `branchId` on couriers, orders and queries from day one.
2. Can one courier work for several restaurants? If so, use one account plus a membership table.
3. Do orders come from external systems such as WooCommerce? If so, plan a status mapping (Phase 9).
4. Which channel sends codes: SMS or WhatsApp?

### 13.1 Decisions for Project B

These override anything in sections 1-12, which describe Project A only.

| Topic | Decision |
|---|---|
| Order creation | Couriers can never create orders. Only the customer and the manager can |
| Cash on delivery | Same logic as [7.6](#76-cash-workflow): collect, report handover, manager confirms |
| Weak network | Courier actions are saved on the device and sent later ([Phase 6](#phase-6-courier-dashboard)) |
| Automatic assignment | By turn, among free couriers only. No distance logic ([Phase 7](#phase-7-manual-assignment)) |
| Failed and returned orders | Tracked until the restaurant confirms the return ([Phase 9](#phase-9-status-workflow)) |
| Subscriptions | No subscription or expiry. Do not port the subscription checks |
| Reports | Detailed daily reports ([Phase 9A](#phase-9a-daily-reports)) |
| Order deletion | Orders are never deleted, only cancelled with a reason |
| Customer notifications and tracking | Not in the first version |

**Proposed, not yet confirmed:** (a) the courier confirms receipt of an assignment, and the manager is alerted if there is no confirmation in time; (b) separate staff roles (manager, cashier, dispatcher). Do not build either until confirmed.

### Phase 1: Database schema

- **Implement:**

  | Entity | Key fields |
  |---|---|
  | `Courier` | tenantId, branchId?, name, phoneE164, email?, passwordHash?, accountStatus (`invited`, `active`, `disabled`), tokenVersion, isAvailable, lastAssignedAt, vehicleType, vehicleNumber, nationalId (encrypted), emergencyContact, location, locationUpdatedAt |
  | `Order` additions | courierId?, number, status (adds `failed`, `returned`), version, estimatedAt, cash block, failReason?, cancelReason? |
  | `OrderEvent` | orderId, tenantId, type, fromStatus, toStatus, actorType, actorId, actionId? (unique), occurredAt, metadata, createdAt |
  | `OrderAssignment` | orderId, courierId, assignedBy, assignedAt, unassignedAt?, reason? |
  | `Notification` | tenantId, recipientType, recipientId, type, data, readAt? |
  | `PushSubscription` | courierId, endpoint, keys, createdAt |
  | `OneTimeCode` / `Session` | hashed value, expiry, attempts / revokedAt |

- **Backend components:** models, migrations, phone normaliser.
- **Frontend components:** none.
- **APIs:** none.
- **Dependencies:** none.
- **Business rules:** unique `(tenantId, phoneE164)`; password hash and national ID excluded from default reads; couriers are deactivated, never deleted; events are never edited.
- **Tests:** duplicate phones rejected under concurrent inserts; the hash never appears in default reads.

### Phase 2: Account creation

- **Implement:** courier list, create, edit, deactivate, re-invite.
- **Backend components:** validation schema, service, invitation sender, role check.
- **Frontend components:** paginated list with search, form, deactivate dialog, copyable login link.
- **APIs:** `GET /couriers`, `POST /couriers`, `PATCH /couriers/:id`, `POST /couriers/:id/deactivate`, `POST /couriers/:id/invite`.
- **Dependencies:** Phase 1.
- **Business rules:** managers only; validation errors are 400 or 422, duplicates 409; duplicates also checked on edit; **deactivation is immediate** and ends all sessions, even with active orders or cash; `assigned` orders go back to `ready`, `delivering` orders are flagged for the manager to reassign, and held cash stays recorded against the courier until the manager confirms receiving it.
- **Tests:** each invalid field; duplicates; other tenant gives 404; courier role gives 403; more than one page of couriers is reachable.

### Phase 3: Authentication and first password

- **Implement:** phone → code → create password → session; then phone and password; plus reset.
- **Backend components:** code service, password hashing, session service, shared rate limiter such as Redis.
- **Frontend components:** phone step, code step, password step, login, "forgot password".
- **APIs:** `POST /courier-auth/start`, `/verify-code`, `/set-password`, `/login`, `/refresh`, `/logout`, `/forgot-password`; `GET /courier-auth/me`.
- **Dependencies:** Phases 1-2.
- **Business rules:** respond identically whether or not the phone exists; codes are hashed, single use, expire quickly and limit attempts; use `HttpOnly`, `Secure`, `SameSite` cookies with a short access token and rotating refresh token; the server must refuse to start without its secret; reset and deactivation revoke sessions; limit by account and by IP.
- **Tests:** a password cannot be set without a valid code; expired and reused codes fail; **a wrong password keeps the user on the login page**; deactivated couriers cannot log in.

### Phase 4: Routes and access protection

- **Implement:** a separate courier area, protected on the server.
- **Backend components:** `requireRole('courier')` and `requireRole('manager')`, deny by default; separate routers for `/courier/*` and `/manage/*`.
- **Frontend components:** middleware or a server layout check, courier layout, login redirect.
- **APIs:** `GET /courier-auth/me`.
- **Dependencies:** Phase 3.
- **Business rules:**

  | Visitor | Courier login | Courier area | Manager area |
  |---|---|---|---|
  | Not logged in | Allowed | → courier login | → manager login |
  | Courier, same tenant | → courier dashboard | Allowed | → courier dashboard |
  | Courier, other tenant | Allowed | → that tenant's login | Denied |
  | Manager | Allowed | Denied | Allowed |

  The API must enforce the same rules; hiding pages is not security.
- **Tests:** every cell, by direct URL and by API; an automated check that every route declares a role.

### Phase 4A: Order creation

- **Implement:** order creation for customers and managers.
- **Backend components:** one order service that calculates everything on the server.
- **Frontend components:** customer checkout, manager quick order.
- **APIs:** `POST /orders` (customer), `POST /manage/orders` (manager).
- **Dependencies:** Phases 1 and 4.
- **Business rules:** **no courier permission to create orders**; prices, variants, add-ons, discounts and delivery fee come from the server; reject addresses outside the delivery distance; never store `(0,0)`; give each order a readable number, unique per tenant.
- **Tests:** courier gets 403; tampered prices ignored; out-of-range address rejected; simultaneous orders get different numbers.

### Phase 5: PWA

- **Implement:** the seven items in [5.6](#56-what-project-b-needs).
- **Backend components:** manifest endpoint, icon generation.
- **Frontend components:** service worker, explicit registration, install prompt, offline page, update message.
- **APIs:** `GET /{tenant}/delivery/manifest.webmanifest`.
- **Dependencies:** Phase 4.
- **Business rules:** courier `scope` and `id` differ from the main app; never cache authenticated responses in the service worker (offline order data is handled separately in Phase 6); clear caches on logout.
- **Tests:** install on real Android and iOS devices; both apps installed side by side; the worker shows as active; offline launch; update flow.

### Phase 6: Courier dashboard

- **Implement:** active orders, history, own profile, availability switch, cash summary.
- **Backend components:** queries that take the courier id from the session.
- **Frontend components:** order list, history with paging, profile, availability switch.
- **APIs:** `GET /courier/orders?scope=active|history`, `GET /courier/me`, `PATCH /courier/me/availability`, `POST /courier/me/location`.
- **Dependencies:** Phases 3-4.
- **Business rules:** no courier id in any URL or body; "online" is derived from recent activity, not stored as a flag; use the tenant's currency; GET requests never write.
- **Tests:** courier A never sees B's orders; paging; empty and error states; "online" expires.

**Weak or lost network**

- Keep the minimum data for active orders only (number, name, phone, address, items, notes, amount) on the device, so it can be read offline. Delete it when the order closes and on logout.
- Save "start", "deliver" (with the cash confirmation) and "fail" in IndexedDB before sending. Each has a unique `actionId` and the time it happened.
- Retry in order when the connection returns and when the app opens. Do not rely on Background Sync, which iOS does not support.
- Show "waiting to send" until the server confirms. Never show it as synced before that.
- The server applies each `actionId` once. It stores both the device time and the received time.
- If the order was cancelled or reassigned meanwhile, return 409, tell the courier and alert the manager. Do not drop a cash confirmation silently.
- If the session expired, keep the queue, ask for login, then send. Warn before logout while actions are waiting.
- **Tests:** airplane mode through a full delivery; app closed before reconnecting; lost response then retry; order reassigned while offline.

### Phase 7: Manual assignment

- **Implement:** assign, reassign, unassign, with history, and simple automatic assignment by turn.
- **Backend components:** one assignment service used by manual and automatic assignment, in a transaction.
- **Frontend components:** courier picker showing availability, last seen, active order count and distance.
- **APIs:** `POST /manage/orders/:id/assignment`, `DELETE /manage/orders/:id/assignment`, `GET /manage/couriers?assignable=true`.
- **Dependencies:** Phases 1, 2 and 6.
- **Automatic assignment:** when an order becomes `ready`, pick a courier who is active, available, online and **free** (no order in `assigned`, `delivering` or `failed`). Among them, take the one whose last assignment is oldest; never assigned goes first. No distance calculation. If nobody is free, the order waits as `ready` and the manager is alerted; when a courier becomes free, give them the oldest waiting order. Manual assignment stays possible and may give a busy courier a second order.
- **Business rules:** allowed only from `ready` or `assigned` (and `delivering` with a reason); courier must be active, available and in the same tenant and branch; close the old assignment and open a new one; **collected cash stays with the courier who collected it**; prevent two managers assigning at once by checking the order version.
- **Tests:** inactive, unavailable, other-tenant and other-branch couriers; delivered and cancelled orders rejected; simultaneous assignment; history is complete.

### Phase 8: Order details

- **Implement:** the full courier order view.
- **Backend components:** a courier-specific response containing only necessary fields.
- **Frontend components:** customer card with call button, map and directions, items with variants and add-ons, totals, notes.
- **APIs:** `GET /courier/orders/:id`.
- **Dependencies:** Phases 6-7.
- **Business rules:** **show order notes, item instructions and restaurant delivery instructions**, all missing in Project A; use stored totals rather than recalculating; hide customer phone and location some time after completion; never store `(0,0)` for an unknown location.
- **Tests:** another courier's order gives 404; notes visible; missing coordinates handled; long addresses and right-to-left layout.

### Phase 9: Status workflow

- **Implement:** a server-side state machine.

  | From | Allowed next | Actor |
  |---|---|---|
  | `pending` | `confirmed`, `cancelled` | Manager |
  | `confirmed` | `preparing`, `cancelled` | Manager |
  | `preparing` | `ready`, `cancelled` | Manager |
  | `ready` | `assigned`, `cancelled` | Manager, system |
  | `assigned` | `delivering` | Courier |
  | `assigned` | `ready`, `cancelled` | Manager |
  | `delivering` | `delivered` | Courier |
  | `delivering` | `failed` (with reason) | Courier, manager |
  | `delivering` | `assigned` (another courier, with reason) | Manager |
  | `failed` | `returned` | Manager |
  | `returned` | `ready` (try again), `cancelled` | Manager |

  `failed` replaces courier cancellation.

  **Failed and returned orders:** the courier chooses a reason (no answer, wrong address, customer refused, other). A customer cancellation during delivery is also recorded as `failed`. The courier brings the order back and the manager confirms receipt (`returned`), then sends it again or cancels it. Until then the courier is not free. Cash becomes `not_applicable`; if the order is sent again it returns to `pending`.
- **Backend components:** transition table, status service, event writer, cash service, outbox for side effects.
- **Frontend components:** only valid buttons, cash confirmation, failure reason, timeline.
- **APIs:** `POST /courier/orders/:id/start`, `/deliver`, `/fail`; `POST /manage/orders/:id/status`, `/fail`, `/confirm-return`; the cash endpoints from [7.6](#76-cash-workflow).
- **Dependencies:** Phases 1, 7 and 8.
- **Business rules:** status, timestamp, event and cash change in one transaction; the cash check applies to **every** path to `delivered`, including the manager's; repeated requests are harmless; an invalid transition is 409; for external systems, map statuses explicitly, retry failed syncs, and ignore echoes of your own updates.
- **Tests:** every allowed and forbidden transition; double tap; cash orders through each path; events match changes.

### Phase 9A: Daily reports

- **Implement:** a daily report with full detail, for any date or date range.
- **Contents:**
  - **Summary:** orders created, delivered, failed, returned, cancelled and still open; sales, delivery fees, totals by payment method.
  - **Per courier:** assigned, delivered, failed, returned and reassigned counts; average delivery time; delivery fees; cash collected, awaiting confirmation, handed over and still held.
  - **Per order:** number, customer, address, items, amounts, payment method, courier, time of each status, who did it, failure or cancellation reason, cash status.
  - **Carried over:** cash still not handed over from earlier days.
- **Backend components:** report queries built on `OrderEvent`, assignments and the cash block.
- **Frontend components:** date filter, courier filter, summary, detail table, Excel and PDF export.
- **APIs:** `GET /manage/reports/daily?from=&to=&courierId=`, `GET /manage/reports/daily/export`.
- **Dependencies:** Phases 7 and 9.
- **Business rules:** managers only, own tenant only; a day follows the restaurant's time zone; cash counts on the day it was collected or handed over, not the order date.
- **Tests:** orders around midnight; reassigned and offline-synced orders; totals equal the sum of the rows.

### Phase 10: Notifications and realtime

- **Implement:** in-app notifications, live updates, Web Push.
- **Backend components:** notification service fed by the outbox, realtime channel, Web Push with VAPID keys, cleanup of expired subscriptions.
- **Frontend components:** permission request after a user action, notification list with read state, sound, live connection with polling fallback.
- **APIs:** `GET /notifications`, `POST /notifications/:id/read`, `POST /push/subscriptions`, `DELETE /push/subscriptions/:id`.
- **Dependencies:** Phases 5, 7 and 9.
- **Business rules:**

  | Event | Courier | Manager |
  |---|---|---|
  | New order | | In-app, sound |
  | Assigned | Push, in-app | |
  | Reassigned or cancelled | Push to the previous courier too | |
  | Started | | In-app |
  | Delivered or failed | | In-app |
  | No free courier, or offline action rejected | | In-app, sound |

  Push must not contain customer phone or address; users may only join channels they are authorised for; re-fetch data after reconnecting. Serverless hosting such as Vercel generally needs a managed realtime service. iOS supports Web Push only for apps added to the home screen.
- **Tests:** app open, in background, closed, and phone locked, on real devices; permission denied; no duplicates; cross-tenant channel rejected.

### Phase 11: Security and tenant isolation

- **Implement:** a review pass; most controls belong in earlier phases.
- **Backend components:** a tenant-scoped data layer that cannot be bypassed by accident, strict body validation, audit log.
- **Frontend components:** Content Security Policy, no sensitive data in browser storage beyond the minimal active-order data in Phase 6.
- **APIs:** all.
- **Dependencies:** all earlier phases.
- **Business rules:** identity and tenant come only from the session; every route except login, order creation and webhooks requires authentication; explicit response fields; national ID encrypted and visible to managers only; no internal error text; all prices from the server.
- **Tests:** turn each finding in [11.1](#111-findings) into an automated test; run every endpoint with no token, the wrong role and the wrong tenant; send objects where strings are expected.

### Phase 12: Testing and deployment

- **Implement:** test suite, monitoring, staged release. Project A has no tests to port.
- **Backend components:** health check, structured logs without personal data, migrations with rollback.
- **Frontend components:** end-to-end tests, error reporting.
- **APIs:** health endpoint.
- **Dependencies:** all.
- **Business rules:** release behind a per-tenant flag, like `hasDeliverySystem`; configure CORS origins and domains by environment; HTTPS everywhere; back up before migrating.
- **Tests, full journey:**
  1. Manager creates a courier.
  2. Courier verifies the phone, sets a password and installs the app.
  3. A customer places a cash order; the manager confirms, prepares and assigns it.
  4. The courier gets a push notification **with the phone locked**.
  5. The courier starts, delivers and confirms cash.
  6. The courier reports the handover; the manager confirms it.
  7. The timeline shows every step with its actor.
  8. Repeat with reassignment, cancellation, failure and return, a lost connection, and a second tenant, then check the daily report.

### Suggested order

Build Phases 1-4 first; nothing else is safe without them. Phases 6-9 then give a usable product with polling. Add 5 and 10 together, since push needs the service worker. Apply 11 throughout, and 12 before release.

---

## 14. Not verified

| Item | How to check |
|---|---|
| Whether the service worker is registered in production | Browser tools → Application → Service Workers |
| Install behaviour on Android and iOS | Real devices |
| Which manifest the browser uses on courier pages | Browser tools → Application → Manifest |
| Whether `*.tag-menu.vercel.app` tenants work | Open one in production |
| Actual database indexes, and whether the 2dsphere index accepts these documents | `db.deliverypeople.getIndexes()` (default collection name; confirm it) |
| Effect of a trial expiring on `/api/orders`. The cached restaurant is a plain object without `.save()`, so the first request after expiry may return 500 | Test environment with an expired trial |
| Production values of environment variables, especially `JWT_SECRET` | Hosting settings |
| Findings S1-S9 against a running server | Authorised test in a non-production environment |
| The interface bugs in [2.4](#24-edit-disable-delete), [3.7](#37-known-authentication-problems) and [6.2](#62-a-manual-assignment) | Browser test |
