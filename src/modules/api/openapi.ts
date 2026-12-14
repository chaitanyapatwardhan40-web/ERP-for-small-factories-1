/**
 * The API described for tools that read OpenAPI (Postman, code generators).
 * Kept short: the paths, their parameters and what they answer.
 */
const list = (ref: string) => ({ type: "object", properties: { object: { const: "list" }, data: { type: "array", items: { $ref: ref } }, has_more: { type: "boolean" }, next_cursor: { type: ["string", "null"] } } });
const paging = [
  { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
  { name: "cursor", in: "query", schema: { type: "string" }, description: "next_cursor from the page before" },
  { name: "updated_since", in: "query", schema: { type: "string", format: "date-time" } },
];
const id = { name: "id", in: "path", required: true, schema: { type: "string", format: "uuid" } };
const ok = (schema: object) => ({ "200": { description: "OK", content: { "application/json": { schema } } } });
const errors = { "401": { $ref: "#/components/responses/Error" }, "404": { $ref: "#/components/responses/Error" }, "422": { $ref: "#/components/responses/Error" }, "429": { $ref: "#/components/responses/Error" } };
const address = { type: "object", properties: { line1: { type: "string" }, line2: { type: "string" }, city: { type: "string" }, state: { type: "string" }, postal_code: { type: "string" }, country: { type: "string" } } };

export function openApiSpec(base: string) {
  return {
    openapi: "3.1.0",
    info: { title: "Kitwise API", version: "1", description: "Customers, items and stock, orders, shipments, invoices and purchase orders of one company. Every call needs a key from Settings → API and webhooks." },
    servers: [{ url: `${base}/api/v1` }],
    security: [{ key: [] }],
    components: {
      securitySchemes: { key: { type: "http", scheme: "bearer", description: "kw_live_… for the company, kw_test_… for its practice copy" } },
      responses: { Error: { description: "Refused", content: { "application/json": { schema: { type: "object", properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" }, details: { type: "object" } } } } } } } } },
      schemas: {
        Address: address,
        Customer: { type: "object", properties: { id: { type: "string" }, code: { type: "string" }, name: { type: "string" }, email: { type: ["string", "null"] }, phone: { type: ["string", "null"] }, terms_days: { type: "integer" }, billing_address: address, shipping_address: address, active: { type: "boolean" } } },
        Item: { type: "object", properties: { id: { type: "string" }, sku: { type: "string" }, name: { type: "string" }, type: { type: "string" }, uom: { type: "string", description: "The unit it is stocked and used in" }, purchase_uom: { type: ["string", "null"], description: "The unit it is bought in, when that is another one (bar, spool, box)" }, purchase_factor: { type: "number", description: "Stock units in one purchase unit" }, supplied_by_customer_id: { type: ["string", "null"], description: "The customer who supplies the part for their own builds; such a part is counted and never bought or valued" }, serial_numbers: { type: "boolean", description: "Each finished unit gets a serial number" }, price: { type: "number" }, on_hand: { type: "number" }, available: { type: "number", description: "On the shelf less what open orders still need" } } },
        Stock: { type: "object", properties: { item_id: { type: "string" }, sku: { type: "string" }, on_hand: { type: "number" }, available: { type: "number" } } },
        Order: {
          type: "object",
          properties: {
            id: { type: "string" },
            number: { type: "string" },
            status: { type: "string", enum: ["draft", "confirmed", "in_production", "partially_shipped", "shipped", "invoiced", "closed", "cancelled"] },
            source: { type: "string", enum: ["office", "web", "shopify", "portal", "api"] },
            external_ref: { type: ["string", "null"] },
            customer_id: { type: "string" },
            customer_po: { type: ["string", "null"] },
            order_date: { type: "string", format: "date" },
            subtotal: { type: "number" },
            lines: { type: "array", items: { type: "object", properties: { item_id: { type: "string" }, sku: { type: "string" }, qty: { type: "number" }, unit_price: { type: "number" }, qty_shipped: { type: "number" } } } },
          },
        },
        NewOrder: {
          type: "object",
          required: ["lines"],
          properties: {
            customer_id: { type: "string" },
            customer: { type: "object", required: ["email"], properties: { email: { type: "string" }, name: { type: "string" }, company: { type: "string" }, phone: { type: "string" }, address } },
            customer_po: { type: "string" },
            requested_date: { type: "string", format: "date" },
            ship_to: address,
            notes: { type: "string" },
            freight: { type: "number" },
            external_ref: { type: "string", description: "Your own id: sending the same one again returns the first order instead of making a second" },
            confirm: { type: "boolean" },
            lines: { type: "array", items: { type: "object", required: ["qty"], properties: { item_id: { type: "string" }, sku: { type: "string" }, qty: { type: "number" }, unit_price: { type: "number" } } } },
          },
        },
        Shipment: { type: "object", properties: { id: { type: "string" }, number: { type: "string" }, status: { type: "string" }, order_id: { type: "string" }, carrier: { type: ["string", "null"] }, tracking: { type: ["string", "null"] }, tracking_url: { type: ["string", "null"] }, shipped_at: { type: ["string", "null"] } } },
        Invoice: { type: "object", properties: { id: { type: "string" }, number: { type: "string" }, status: { type: "string" }, customer_id: { type: "string" }, issue_date: { type: "string" }, due_date: { type: "string" }, total: { type: "number" }, amount_open: { type: "number" }, pay_link_url: { type: ["string", "null"] } } },
        PurchaseOrder: { type: "object", properties: { id: { type: "string" }, number: { type: "string" }, status: { type: "string" }, vendor_id: { type: "string" }, expected_date: { type: ["string", "null"] }, lines: { type: "array", description: "qty and unit_cost are in the line's uom; stock_factor is the stock units in one", items: { type: "object" } } } },
      },
    },
    paths: {
      "/customers": {
        get: { summary: "List customers", parameters: [...paging, { name: "q", in: "query", schema: { type: "string" } }, { name: "email", in: "query", schema: { type: "string" } }], responses: { ...ok(list("#/components/schemas/Customer")), ...errors } },
        post: { summary: "Add a customer", requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Customer" } } } }, responses: { "201": { description: "Created" }, "409": { $ref: "#/components/responses/Error" }, ...errors } },
      },
      "/customers/{id}": {
        get: { summary: "One customer", parameters: [id], responses: { ...ok({ $ref: "#/components/schemas/Customer" }), ...errors } },
        patch: { summary: "Change a customer", parameters: [id], responses: { ...ok({ $ref: "#/components/schemas/Customer" }), ...errors } },
      },
      "/items": { get: { summary: "List items with stock", parameters: [...paging, { name: "q", in: "query", schema: { type: "string" } }, { name: "sku", in: "query", schema: { type: "string" } }, { name: "sold_online", in: "query", schema: { type: "boolean" } }], responses: { ...ok(list("#/components/schemas/Item")), ...errors } } },
      "/items/{id}": { get: { summary: "One item with stock", parameters: [id], responses: { ...ok({ $ref: "#/components/schemas/Item" }), ...errors } } },
      "/stock": { get: { summary: "On hand and available", parameters: [...paging, { name: "sku", in: "query", schema: { type: "string" } }, { name: "item_id", in: "query", schema: { type: "string" } }], responses: { ...ok(list("#/components/schemas/Stock")), ...errors } } },
      "/orders": {
        get: { summary: "List sales orders", parameters: [...paging, { name: "status", in: "query", schema: { type: "string" } }, { name: "customer_id", in: "query", schema: { type: "string" } }, { name: "external_ref", in: "query", schema: { type: "string" } }], responses: { ...ok(list("#/components/schemas/Order")), ...errors } },
        post: { summary: "Place an order (a draft unless confirm is true)", requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/NewOrder" } } } }, responses: { "201": { description: "Created" }, "200": { description: "Already placed with this external_ref" }, ...errors } },
      },
      "/orders/{id}": { get: { summary: "One order", parameters: [id], responses: { ...ok({ $ref: "#/components/schemas/Order" }), ...errors } } },
      "/orders/{id}/confirm": { post: { summary: "Confirm a draft order (credit checks apply)", parameters: [id], responses: { ...ok({ $ref: "#/components/schemas/Order" }), ...errors } } },
      "/shipments": { get: { summary: "List shipments", parameters: [...paging, { name: "order_id", in: "query", schema: { type: "string" } }, { name: "status", in: "query", schema: { type: "string" } }], responses: { ...ok(list("#/components/schemas/Shipment")), ...errors } } },
      "/shipments/{id}": { get: { summary: "One shipment with tracking", parameters: [id], responses: { ...ok({ $ref: "#/components/schemas/Shipment" }), ...errors } } },
      "/invoices": { get: { summary: "List invoices", parameters: [...paging, { name: "status", in: "query", schema: { type: "string" } }, { name: "customer_id", in: "query", schema: { type: "string" } }], responses: { ...ok(list("#/components/schemas/Invoice")), ...errors } } },
      "/invoices/{id}": { get: { summary: "One invoice", parameters: [id], responses: { ...ok({ $ref: "#/components/schemas/Invoice" }), ...errors } } },
      "/purchase-orders": { get: { summary: "List purchase orders", parameters: [...paging, { name: "status", in: "query", schema: { type: "string" } }], responses: { ...ok(list("#/components/schemas/PurchaseOrder")), ...errors } } },
      "/purchase-orders/{id}": { get: { summary: "One purchase order", parameters: [id], responses: { ...ok({ $ref: "#/components/schemas/PurchaseOrder" }), ...errors } } },
    },
    webhooks: Object.fromEntries(
      ["order.confirmed", "shipment.shipped", "invoice.created", "receipt.created", "payment.received"].map((e) => [
        e,
        { post: { summary: `Sent when ${e.replace(".", " is ")}`, requestBody: { content: { "application/json": { schema: { type: "object", properties: { id: { type: "string" }, type: { const: e }, created_at: { type: "string" }, data: { type: "object" } } } } } }, responses: { "200": { description: "Received" } } } },
      ]),
    ),
  };
}
