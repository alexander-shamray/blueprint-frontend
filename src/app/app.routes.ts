import { Routes } from '@angular/router';
import { PERMISSIONS } from '@core/api/types';
import { permissionGuard } from '@core/auth/permission.guard';
import { signedInGuard } from '@core/auth/signed-in.guard';
import { checkoutGuard } from '@core/cart/checkout.guard';

/**
 * Ionic stacks pages by the first segment under `tabs`. Checkout and Order
 * placed are under `cart/` so that they are pushed onto the Cart tab's stack and
 * back returns to the cart (spec §5).
 */
export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'tabs/products' },
  {
    path: 'tabs',
    loadComponent: () => import('./tabs/tabs.page').then((m) => m.TabsPage),
    children: [
      {
        path: 'products',
        loadComponent: () => import('@features/products/products.page').then((m) => m.ProductsPage),
      },
      {
        // Pushed on the Products tab's stack, and anonymous as the listing is,
        // so a link to one product opens signed out.
        path: 'products/:id',
        loadComponent: () => import('@features/products/product.page').then((m) => m.ProductPage),
      },
      {
        path: 'cart',
        loadComponent: () => import('@features/cart/cart.page').then((m) => m.CartPage),
      },
      {
        path: 'cart/checkout',
        canActivate: [checkoutGuard],
        loadComponent: () => import('@features/checkout/checkout.page').then((m) => m.CheckoutPage),
      },
      {
        path: 'cart/placed/:id',
        loadComponent: () => import('@features/order-placed/order-placed.page').then((m) => m.OrderPlacedPage),
      },
      {
        // The buyer's own history (spec §5.7). The read needs a principal and
        // no permission, so the guard asks for a session; the tab hides while
        // there is none, and the BFF decides whose orders come back.
        path: 'orders',
        canActivate: [signedInGuard],
        loadComponent: () => import('@features/orders/orders.page').then((m) => m.OrdersPage),
      },
      {
        // Pushed on the History tab's stack, so back returns to the list.
        path: 'orders/:id',
        canActivate: [signedInGuard],
        loadComponent: () => import('@features/orders/order-detail.page').then((m) => m.OrderDetailPage),
      },
      {
        path: 'publish',
        // The guard refuses a direct navigation even though the tab is hidden.
        // The e2e smoke asserts both halves for the `browser` user (spec §7).
        canActivate: [permissionGuard(PERMISSIONS.catalogWrite)],
        loadComponent: () => import('@features/publish/publish.page').then((m) => m.PublishPage),
      },
      {
        // Staff's, and hidden rather than protected here: every packing route asks
        // the caller's permission itself (client-architecture.md §24).
        path: 'packing',
        canActivate: [permissionGuard(PERMISSIONS.ordersFulfil)],
        loadComponent: () => import('@features/packing/packing.page').then((m) => m.PackingPage),
      },
      {
        // Pushed on the Packing tab's stack, so back returns to the queue.
        path: 'packing/:id',
        canActivate: [permissionGuard(PERMISSIONS.ordersFulfil)],
        loadComponent: () => import('@features/packing/packing-order.page').then((m) => m.PackingOrderPage),
      },
      {
        path: 'account',
        loadComponent: () => import('@features/account/account.page').then((m) => m.AccountPage),
      },
      { path: '', pathMatch: 'full', redirectTo: 'products' },
    ],
  },
  // A mistyped or outdated link. With no match the first navigation rejects, and the
  // shell stays blank with no tab bar. An address under `tabs` ends here too.
  { path: '**', redirectTo: 'tabs/products' },
];
