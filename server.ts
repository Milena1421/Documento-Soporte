import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import dotenv from "dotenv";

dotenv.config();

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // Siigo API Proxy / Integration
  app.post("/api/siigo/create-document", async (req, res) => {
    const { extractedData } = req.body;
    
    try {
      // 1. Authenticate with Siigo
      const authResponse = await fetch("https://api.siigo.com/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: process.env.SIIGO_USERNAME,
          access_key: process.env.SIIGO_ACCESS_KEY,
        }),
      });

      if (!authResponse.ok) {
        const errorData = await authResponse.json();
        return res.status(401).json({ error: "Siigo Authentication Failed", details: errorData });
      }

      const authData = await authResponse.json();
      const access_token = authData.access_token;

      if (!access_token) {
        return res.status(401).json({ error: "Siigo Authentication Failed: No access token received", details: authData });
      }

      const siigoHeaders: any = {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${access_token}`,
        "Partner-Id": "DocSoporteI365"
      };

      const siigoHeadersNoPartner: any = {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${access_token}`
      };

      // 2. Apply Business Rules & Smart Discovery
      const isIA = extractedData.isIATool;
      const ccLastFour = extractedData.creditCardLastFour;
      
      let paymentMethodName = "otras cuentas por pagar";
      if (ccLastFour === "5405") {
        paymentMethodName = "Pago TC Jeison";
      }
      
      // Fetch Accounts to find a valid one
      const accountsRes = await fetch("https://api.siigo.com/v1/accounts?page_size=100", {
        headers: siigoHeaders
      });
      const accountsData = await accountsRes.json();
      const allAccounts = Array.isArray(accountsData) ? accountsData : (accountsData.results || []);
      
      let accountCode = isIA ? "51202502" : "51050601";
      let selectedAccountName = isIA ? "Cloud Computing" : "Honorarios";
      
      if (allAccounts && allAccounts.length > 0) {
        const preferred = isIA ? ["51103502", "51202502", "512025", "5120", "51"] : ["51103502", "51050601", "510506", "5105", "51"];
        let foundAccount = null;
        
        for (const prefix of preferred) {
          foundAccount = allAccounts.find((a: any) => a.code === prefix && a.movement);
          if (!foundAccount) {
            foundAccount = allAccounts.find((a: any) => a.code.startsWith(prefix) && a.movement);
          }
          if (foundAccount) break;
        }
        
        if (foundAccount) {
          accountCode = foundAccount.code;
          selectedAccountName = foundAccount.name;
          console.log(`Smart Account Discovery: Using ${accountCode} (${selectedAccountName})`);
        } else {
          // Find any expense account (usually starts with 5)
          const expenseAccount = allAccounts.find((a: any) => a.code.startsWith('5') && a.movement);
          const firstMovement = expenseAccount || allAccounts.find((a: any) => a.movement);
          if (firstMovement) {
            accountCode = firstMovement.code;
            selectedAccountName = firstMovement.name;
            console.log(`Fallback Account: Using ${accountCode} (${selectedAccountName})`);
          } else {
            console.warn("No movement accounts found in Siigo account.");
          }
        }
      } else {
        console.warn("No accounts found in Siigo account.");
      }

      // Fetch Cost Centers
      const costCentersRes = await fetch("https://api.siigo.com/v1/cost-centers?page_size=100", {
        headers: siigoHeaders
      });
      const allCostCenters = await costCentersRes.json();
      let costCenterId = 0;
      let costCenterName = "N/A";
      
      if (Array.isArray(allCostCenters) && allCostCenters.length > 0) {
        const match = allCostCenters.find((c: any) => 
          c.name.includes('02 -0101 Operación Ing365') ||
          c.name.toLowerCase().includes('operacion') ||
          c.name.toLowerCase().includes('ia') || 
          c.name.toLowerCase().includes('administracion')
        );
        const selected = match || allCostCenters[0];
        costCenterId = selected.id;
        costCenterName = selected.name;
        console.log(`Using Cost Center: ${costCenterName} (ID: ${costCenterId})`);
      }

      // 0. Validate Identification
      // Sanitize: Siigo only accepts alphanumeric characters for identification
      // Priority: 1. DB Identification (preserves leading zeros), 2. Extracted Identification
      const rawId = extractedData.idNumberFromDb || extractedData.idNumber || "";
      const idNumber = String(rawId).replace(/[^a-zA-Z0-9]/g, "").trim();
      if (!idNumber) {
        console.error("Missing identification number in extracted data.");
        return res.status(400).json({ error: "El número de identificación es requerido para procesar en Siigo." });
      }

      // Date Adjustment Logic: If date is March 4th, 2026, or a weekend, move to next business day
      let finalDate = extractedData.date;
      try {
        const d = new Date(finalDate + "T00:00:00Z");
        if (!isNaN(d.getTime())) {
          // Rule: If it's March 4th, 2026, move to next day
          if (d.getUTCFullYear() === 2026 && d.getUTCMonth() === 2 && d.getUTCDate() === 4) {
            console.log("Date is March 4th, adjusting to next business day...");
            d.setUTCDate(d.getUTCDate() + 1);
          }
          
          // Rule: Ensure it's a business day (Mon-Fri)
          const originalDay = d.getUTCDay();
          while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
            d.setUTCDate(d.getUTCDate() + 1);
          }
          
          if (d.toISOString().split('T')[0] !== finalDate) {
            console.log(`Date adjusted from ${finalDate} to ${d.toISOString().split('T')[0]}`);
            finalDate = d.toISOString().split('T')[0];
          }
        }
      } catch (e) {
        console.error("Error adjusting date:", e);
      }

      // 1. Check if Customer (Provider) exists in Siigo (Using Identification)
      console.log(`Searching for customer with identification: ${idNumber}`);
      const customerResponse = await fetch(`https://api.siigo.com/v1/customers?identification=${idNumber}`, {
        headers: siigoHeaders
      });
      
      const customerData = await customerResponse.json();
      let customerExists = false;
      if (customerResponse.ok && customerData.results && customerData.results.length > 0) {
        customerExists = true;
        console.log(`Customer found: ${customerData.results[0].name[0]}`);
      }

      // 2. Create Customer if not exists
      if (!customerExists) {
        console.log(`Customer ${idNumber} not found. Creating...`);
        const providerName = extractedData.providerNameFromDb || extractedData.clientName;
        
        const createCustomerRes = await fetch("https://api.siigo.com/v1/customers", {
          method: "POST",
          headers: siigoHeaders,
          body: JSON.stringify({
            type: "Other",
            person_type: idNumber.length > 10 ? "Company" : "Person",
            id_type: extractedData.idType === "NIT" ? "31" : "13",
            identification: idNumber,
            name: [providerName],
            commercial_name: providerName,
            active: true,
            vat_responsible: false,
            fiscal_responsibilities: [{ code: "R-99-PN" }],
            address: {
              address: "Dirección por definir",
              city: { country_code: "Co", state_code: "11", city_code: "11001" }
            },
            phones: [{ indicator: "57", number: "3000000000", extension: "" }],
            contacts: [{ first_name: providerName, last_name: "Soporte", email: "correo@ejemplo.com", phone: { indicator: "57", number: "3000000000", extension: "" } }]
          })
        });
        
        if (!createCustomerRes.ok) {
          const err = await createCustomerRes.json();
          console.error("Error creating customer:", err);
          return res.status(createCustomerRes.status).json({ 
            error: "No se pudo crear o encontrar el proveedor en Siigo", 
            details: err 
          });
        } else {
          console.log("Customer created successfully");
        }
      }

      // 3. Fetch valid Document Types (PV/Soporte)
      console.log("Fetching document types...");
      
      // Try multiple endpoints to find document types
      const endpoints = [
        "https://api.siigo.com/v1/document-types?type=PV&page_size=100",
        "https://api.siigo.com/v1/document-types?page_size=100",
        "https://api.siigo.com/v1/document-types?type=FC&page_size=100"
      ];
      
      let fullDocList: any[] = [];
      let docStatus = 0;
      let docRaw: any = null;
      
      for (const url of endpoints) {
        console.log(`Trying endpoint: ${url}`);
        for (const headers of [siigoHeaders, siigoHeadersNoPartner]) {
          try {
            const res = await fetch(url, { headers });
            docStatus = res.status;
            if (res.ok) {
              const data = await res.json();
              const list = Array.isArray(data) ? data : (data.results || []);
              if (list.length > 0) {
                fullDocList = [...fullDocList, ...list];
                docRaw = data;
                console.log(`Found ${list.length} document types at ${url} (Partner: ${!!headers["Partner-Id"]})`);
              } else {
                docRaw = data;
                console.log(`No document types found at ${url} (Partner: ${!!headers["Partner-Id"]})`);
              }
            } else {
              docRaw = await res.text();
              console.error(`Error at ${url} (Partner: ${!!headers["Partner-Id"]}): ${docStatus}`, docRaw);
            }
          } catch (e) {
            console.error(`Fetch failed for ${url}:`, e);
          }
        }
      }

      // Remove duplicates by ID
      fullDocList = Array.from(new Map(fullDocList.map(item => [item.id, item])).values());
      
      let supportDocType = 0;
      let supportDocName = "N/A";
      let supportDocCode = "";
      
      const foundDoc = fullDocList.find((d: any) => 
        d.name.includes('DS – 1 – Documento soporte') ||
        d.name.toLowerCase().includes('documento soporte') ||
        d.name.toLowerCase().includes('soporte') || 
        d.name.includes('DS - 1 - Documentos soporte') ||
        d.name.toUpperCase().includes('DSIN') ||
        d.name.toUpperCase().includes('DS') ||
        d.code === '51103502' ||
        d.type === 'PV'
      );
      
      if (foundDoc) {
        supportDocType = foundDoc.id;
        supportDocName = foundDoc.name;
        supportDocCode = foundDoc.code;
        console.log(`Found Documento Soporte type: ${supportDocName} (ID: ${supportDocType}, Code: ${supportDocCode})`);
      } else if (fullDocList.length > 0) {
        const fallback = fullDocList.find((d: any) => d.type === 'PV' || d.name.toLowerCase().includes('compra')) || fullDocList[0];
        supportDocType = fallback.id;
        supportDocName = fallback.name;
        supportDocCode = fallback.code;
        console.log(`Using fallback document type: ${supportDocName} (ID: ${supportDocType}, Code: ${supportDocCode})`);
      }

      // 4. Fetch valid Payment Methods
      console.log("Fetching payment types...");
      const paymentEndpoints = [
        supportDocCode ? `https://api.siigo.com/v1/payment-types?document_type=${supportDocCode}&page_size=100` : null,
        "https://api.siigo.com/v1/payment-types?document_type=PV&page_size=100",
        "https://api.siigo.com/v1/payment-types?document_type=FC&page_size=100",
        "https://api.siigo.com/v1/payment-types?page_size=100"
      ].filter(Boolean) as string[];
      
      let fullPaymentList: any[] = [];
      let paymentStatus = 0;
      let paymentRaw: any = null;
      
      for (const url of paymentEndpoints) {
        console.log(`Trying payment endpoint: ${url}`);
        for (const headers of [siigoHeaders, siigoHeadersNoPartner]) {
          try {
            const res = await fetch(url, { headers });
            paymentStatus = res.status;
            if (res.ok) {
              const data = await res.json();
              const list = Array.isArray(data) ? data : (data.results || []);
              if (list.length > 0) {
                fullPaymentList = [...fullPaymentList, ...list];
                paymentRaw = data;
                console.log(`Found ${list.length} payment types at ${url} (Partner: ${!!headers["Partner-Id"]})`);
              } else {
                paymentRaw = data;
                console.log(`No payment types found at ${url} (Partner: ${!!headers["Partner-Id"]})`);
              }
            } else {
              paymentRaw = await res.text();
              console.error(`Error at ${url} (Partner: ${!!headers["Partner-Id"]}): ${paymentStatus}`, paymentRaw);
            }
          } catch (e) {
            console.error(`Fetch failed for payment ${url}:`, e);
          }
        }
      }

      // Remove duplicates by ID
      fullPaymentList = Array.from(new Map(fullPaymentList.map(item => [item.id, item])).values());

      let paymentId = 0;
      let selectedPaymentName = "N/A";
      
      if (fullPaymentList.length > 0) {
        const match = fullPaymentList.find((p: any) => 
          p.name.toLowerCase().includes('otras cuentas por pagar')
        ) || fullPaymentList.find((p: any) => 
          p.name.toLowerCase().includes(paymentMethodName.toLowerCase()) ||
          p.name.toLowerCase().includes('efectivo') ||
          p.name.toLowerCase().includes('contado') ||
          p.name.toLowerCase().includes('caja') ||
          p.name.toLowerCase().includes('debito')
        );
        const selected = match || fullPaymentList[0];
        paymentId = selected.id;
        selectedPaymentName = selected.name;
        console.log(`Using Payment Method: ${selectedPaymentName} (ID: ${paymentId})`);
      }

      // 5. Fetch valid Products to find a code
      console.log("Fetching products...");
      let productList: any[] = [];
      for (const headers of [siigoHeaders, siigoHeadersNoPartner]) {
        try {
          const productsResponse = await fetch("https://api.siigo.com/v1/products?page_size=100", {
            headers
          });
          if (productsResponse.ok) {
            const allProductsRaw = await productsResponse.json();
            const list = Array.isArray(allProductsRaw) ? allProductsRaw : (allProductsRaw.results || []);
            if (list.length > 0) {
              productList = [...productList, ...list];
              console.log(`Found ${list.length} products (Partner: ${!!headers["Partner-Id"]})`);
            }
          }
        } catch (e) {
          console.error("Error fetching products:", e);
        }
      }
      
      // Remove duplicates by code
      productList = Array.from(new Map(productList.map(item => [item.code, item])).values());

      let productCode = ""; 
      
      if (productList.length > 0) {
        const generic = productList.find((p: any) => 
          p.code === '51103502' ||
          p.name.toLowerCase().includes('servicio') || 
          p.name.toLowerCase().includes('gasto') ||
          p.code === '01' ||
          p.code === '1'
        );
        productCode = generic ? generic.code : productList[0].code;
        console.log(`Using Product Code: ${productCode}`);
      } else {
        console.warn("No products found in Siigo account.");
      }

      const amount = Number(extractedData.amount || 0);
      if (amount <= 0) {
        console.error("Invalid amount in extracted data:", amount);
        return res.status(400).json({ error: "El monto del documento debe ser mayor a cero." });
      }
      if (!supportDocType || !productCode || !accountCode || !paymentId) {
        const missing = [];
        if (!supportDocType) missing.push(`Tipo de Documento (Soporte/PV) - Encontrados: ${fullDocList.length}`);
        if (!productCode) missing.push(`Código de Producto (Cualquiera) - Encontrados: ${productList.length}`);
        if (!accountCode) missing.push(`Cuenta Contable (Gasto/Movimiento) - Encontrados: ${Array.isArray(allAccounts) ? allAccounts.length : "N/A"}`);
        if (!paymentId) missing.push(`Método de Pago (Cualquiera) - Encontrados: ${fullPaymentList.length}`);
        
        console.error("Missing Resources in Siigo:", missing);
        console.log("Debug Info:", {
          docTypesCount: fullDocList.length,
          productsCount: productList.length,
          accountsCount: Array.isArray(allAccounts) ? allAccounts.length : "N/A",
          paymentsCount: fullPaymentList.length
        });

        return res.status(400).json({ 
          error: "No se pudieron encontrar los recursos necesarios en Siigo para crear el documento.",
          missingResources: missing,
          details: "Verifica que tu cuenta de Siigo tenga configurados Tipos de Documento Soporte, Productos, Cuentas Contables y Métodos de Pago activos.",
          debug: {
            docStatus,
            paymentStatus,
            docRaw,
            paymentRaw,
            foundDocTypes: fullDocList.map((t: any) => t.name),
            foundProducts: productList.map((p: any) => p.name),
            foundAccounts: Array.isArray(allAccounts) ? allAccounts.length : "N/A",
            foundPayments: fullPaymentList.map((p: any) => p.name)
          }
        });
      }

      // 6. Final Payload Construction
      const siigoPayload: any = {
        document: { id: supportDocType },
        date: finalDate,
        customer: {
          identification: idNumber,
        },
        seller_invoice: extractedData.sellerInvoiceNumber || "0",
        items: [
          {
            code: productCode,
            description: `${selectedAccountName} - ${extractedData.itemDescription} - Factura ${extractedData.sellerInvoiceNumber || '0'}`,
            quantity: extractedData.quantity || 1,
            price: extractedData.unitPrice || amount,
            account_code: accountCode,
            cost_center: costCenterId > 0 ? costCenterId : undefined
          }
        ],
        payments: [
          {
            id: paymentId,
            value: amount,
          }
        ]
      };

      console.log("Sending Payload to Siigo:", JSON.stringify(siigoPayload));

      const createResponse = await fetch("https://api.siigo.com/v1/purchase-invoices", {
        method: "POST",
        headers: siigoHeaders,
        body: JSON.stringify(siigoPayload),
      });

      const siigoResult = await createResponse.json();

      if (!createResponse.ok) {
        console.error("Siigo API Error Details:", siigoResult);
        
        let friendlyError = `Error de Siigo (${createResponse.status}): ${siigoResult.message || createResponse.statusText || "Recurso no encontrado"}`;
        if (createResponse.status === 404) {
          friendlyError = "Error 404: Siigo indica que uno de los IDs enviados no existe. Por favor verifica que el Tipo de Documento, Producto y Cuenta Contable estén activos en tu Siigo.";
        }

        return res.status(createResponse.status).json({ 
          error: friendlyError, 
          details: siigoResult,
          debug: {
            attemptedDocId: supportDocType,
            attemptedDocName: supportDocName,
            attemptedAccount: accountCode,
            attemptedProduct: productCode,
            attemptedPaymentId: paymentId,
            attemptedCostCenter: costCenterId,
            customerIdentification: idNumber,
            availableDocTypes: fullDocList.slice(0, 5).map((t: any) => ({ id: t.id, name: t.name })),
            payloadSent: siigoPayload
          }
        });
      }

      res.json({ 
        status: "success", 
        message: `Documento Soporte #${siigoResult.number} creado exitosamente`, 
        documentNumber: siigoResult.number,
        documentId: siigoResult.id,
        dateUsed: finalDate,
        payload: siigoPayload,
        businessRules: {
          account: accountCode,
          center: costCenterName,
          payment: selectedPaymentName
        }
      });

    } catch (error: any) {
      console.error("Siigo Error:", error);
      res.status(500).json({ error: "Internal Server Error", message: error.message });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log(`DISABLE_HMR: ${process.env.DISABLE_HMR}`);
  });
}

startServer();
