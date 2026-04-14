import { GoogleGenAI, Type } from "@google/genai";

export interface ExtractedData {
  clientName: string;
  idType: string;
  idNumber: string;
  itemDescription: string;
  amount: number;
  quantity: number;
  unitPrice: number;
  paymentMethod: string;
  date: string;
  isIATool: boolean;
  creditCardLastFour?: string;
  sellerInvoiceNumber?: string;
  idNumberFromDb?: string;
  providerNameFromDb?: string;
}

const SCHEMA = {
  type: Type.OBJECT,
  properties: {
    clientName: { type: Type.STRING, description: "Nombre completo del PROVEEDOR (quien emite la factura, ej: Freepik, OpenAI, etc.)" },
    idType: { type: Type.STRING, description: "Tipo de documento del PROVEEDOR (CC, NIT, CE, etc.)" },
    idNumber: { type: Type.STRING, description: "Número de identificación del PROVEEDOR" },
    itemDescription: { type: Type.STRING, description: "Descripción del producto, factura o cuenta de cobro" },
    amount: { type: Type.NUMBER, description: "Valor total del documento" },
    quantity: { type: Type.NUMBER, description: "Cantidad de items o servicios (ej: 24.54)" },
    unitPrice: { type: Type.NUMBER, description: "Precio unitario (ej: 3685.53)" },
    paymentMethod: { type: Type.STRING, description: "Forma de pago detectada" },
    date: { type: Type.STRING, description: "Fecha del documento en formato YYYY-MM-DD" },
    isIATool: { type: Type.BOOLEAN, description: "Verdadero si el documento es por servicios o herramientas de Inteligencia Artificial (ej: OpenAI, Claude, Midjourney, etc.)" },
    creditCardLastFour: { type: Type.STRING, description: "Últimos 4 dígitos de la tarjeta de crédito si aparecen en el documento" },
    sellerInvoiceNumber: { type: Type.STRING, description: "Número de la factura o cuenta de cobro del proveedor" },
  },
  required: ["clientName", "idType", "idNumber", "itemDescription", "amount", "quantity", "unitPrice", "paymentMethod", "date", "isIATool"],
};

export interface AuditResult {
  isValid: boolean;
  score: number;
  observations: string[];
  recommendations: string[];
  suggestedAccount?: string;
}

export async function auditSiigoData(data: ExtractedData): Promise<AuditResult> {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || "" });
  const model = "gemini-3-flash-preview";

  const auditPrompt = `Realiza una auditoría interna contable sobre los siguientes datos extraídos de una factura para crear un Documento Soporte en Siigo.
  Datos: ${JSON.stringify(data)}
  
  Tu tarea es:
  1. Verificar la coherencia entre el nombre del proveedor y su identificación.
  2. Validar si la descripción del item es suficientemente clara para fines contables.
  3. Sugerir la cuenta contable más apropiada (ej: 51202502 para Cloud/IA, 51050601 para honorarios, etc.).
  4. Detectar posibles errores en la fecha o el monto.
  5. Dar un puntaje de confianza de 0 a 100.
  
  Responde en formato JSON con la estructura:
  {
    "isValid": boolean,
    "score": number,
    "observations": string[],
    "recommendations": string[],
    "suggestedAccount": string
  }`;

  const response = await ai.models.generateContent({
    model,
    contents: [{ parts: [{ text: auditPrompt }] }],
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          isValid: { type: Type.BOOLEAN },
          score: { type: Type.NUMBER },
          observations: { type: Type.ARRAY, items: { type: Type.STRING } },
          recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
          suggestedAccount: { type: Type.STRING }
        },
        required: ["isValid", "score", "observations", "recommendations"]
      }
    }
  });

  if (!response.text) {
    throw new Error("No se pudo realizar la auditoría.");
  }

  return JSON.parse(response.text) as AuditResult;
}

export async function extractSiigoData(fileBase64: string, mimeType: string): Promise<ExtractedData> {
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY || "" });
  const model = "gemini-3-flash-preview";

  const prompt = `Extrae la información necesaria para crear un documento soporte en Siigo Nube a partir de este documento. 
  
  REGLAS DE ORO PARA LA EXTRACCIÓN:
  1. 'clientName' y 'idNumber' deben ser los del PROVEEDOR (quien vende el servicio, ej: Freepik, OpenAI, Lovable Labs, etc.). 
  2. NO extraigas los datos de 'Ingenieria 365' ya que ellos son los compradores.
  3. 'itemDescription' DEBE ser detallado. Extrae el concepto o servicio facturado.
  4. 'quantity' y 'unitPrice' deben extraerse con precisión. Si no está desglosado el valor unitario, usa el valor total.
  5. 'sellerInvoiceNumber' es el número de comprobante o consecutivo que viene especificado en la factura.
  6. Analiza si el gasto corresponde a herramientas de Inteligencia Artificial (IA) o Cloud Computing. 
  7. Busca si se menciona una tarjeta de crédito y extrae sus últimos 4 dígitos.`;

  const response = await ai.models.generateContent({
    model,
    contents: [
      {
        parts: [
          { text: prompt },
          {
            inlineData: {
              data: fileBase64.split(",")[1] || fileBase64,
              mimeType,
            },
          },
        ],
      },
    ],
    config: {
      responseMimeType: "application/json",
      responseSchema: SCHEMA,
    },
  });

  if (!response.text) {
    throw new Error("No se pudo extraer información del documento.");
  }

  return JSON.parse(response.text) as ExtractedData;
}
