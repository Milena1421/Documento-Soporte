/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useRef } from 'react';
import { Upload, FileText, CheckCircle2, AlertCircle, Loader2, Copy, ExternalLink, RefreshCcw, X } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { extractSiigoData, ExtractedData, auditSiigoData, AuditResult } from './services/geminiService';
import { ShieldCheck, ShieldAlert, Info, ListChecks, Database } from 'lucide-react';
import { supabase } from './lib/supabase';

export default function App() {
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [isExtracting, setIsExtracting] = useState(false);
  const [isAuditing, setIsAuditing] = useState(false);
  const [extractedData, setExtractedData] = useState<ExtractedData | null>(null);
  const [auditResult, setAuditResult] = useState<AuditResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleFile = async (selectedFile: File) => {
    if (!selectedFile.type.startsWith('image/') && selectedFile.type !== 'application/pdf') {
      setError('Por favor, sube una imagen o un archivo PDF.');
      return;
    }

    setFile(selectedFile);
    setError(null);
    setExtractedData(null);
    setAuditResult(null);
    setSiigoResponse(null);

    const reader = new FileReader();
    reader.onload = async (e) => {
      const base64 = e.target?.result as string;
      setPreview(base64);
      
      // Automatic processing
      setIsExtracting(true);
      try {
        const data = await extractSiigoData(base64, selectedFile.type);
        setExtractedData(data);
        
        // Internal Audit
        setIsAuditing(true);
        const audit = await auditSiigoData(data);
        setAuditResult(audit);
      } catch (err) {
        console.error(err);
        setError('Error al procesar el documento. Asegúrate de que el archivo sea legible.');
      } finally {
        setIsExtracting(false);
        setIsAuditing(false);
      }
    };
    reader.readAsDataURL(selectedFile);
  };

  const onDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(true);
  };

  const onDragLeave = () => {
    setDragActive(false);
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFile(e.dataTransfer.files[0]);
    }
  };

  const handleProcess = async () => {
    if (!preview || !file) return;

    setIsExtracting(true);
    setAuditResult(null);
    setError(null);

    try {
      const data = await extractSiigoData(preview, file.type);
      setExtractedData(data);
      
      setIsAuditing(true);
      const audit = await auditSiigoData(data);
      setAuditResult(audit);
    } catch (err) {
      console.error(err);
      setError('Error al procesar el documento. Asegúrate de que el archivo sea legible.');
    } finally {
      setIsExtracting(false);
      setIsAuditing(false);
    }
  };

  const [isSending, setIsSending] = useState(false);
  const [siigoResponse, setSiigoResponse] = useState<any>(null);
  const [supabaseStatus, setSupabaseStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [isSearchingProvider, setIsSearchingProvider] = useState(false);
  const [showSuccessAlert, setShowSuccessAlert] = useState(false);

  const updateExtractedData = (field: keyof ExtractedData, value: any) => {
    if (!extractedData) return;
    setExtractedData({
      ...extractedData,
      [field]: value
    });
  };

  React.useEffect(() => {
    if (showSuccessAlert) {
      const timer = setTimeout(() => setShowSuccessAlert(false), 10000);
      return () => clearTimeout(timer);
    }
  }, [showSuccessAlert]);

  const searchProviderInSupabase = async (idNumber: string) => {
    setIsSearchingProvider(true);
    try {
      const { data, error } = await supabase
        .from('providers_siigo')
        .select('*')
        .eq('identificacion', idNumber)
        .single();

      if (error && error.code !== 'PGRST116') throw error; // PGRST116 is "not found"
      return data;
    } catch (err) {
      console.error('Error searching provider in Supabase:', err);
      return null;
    } finally {
      setIsSearchingProvider(false);
    }
  };

  const saveToSupabase = async (data: ExtractedData, siigoResult?: any) => {
    setSupabaseStatus('saving');
    try {
      const { error } = await supabase
        .from('documents')
        .insert([
          {
            client_name: data.clientName,
            identificacion: data.idNumber,
            amount: data.amount,
            date: data.date,
            siigo_number: siigoResult?.documentNumber,
            raw_data: data
          }
        ]);

      if (error) throw error;
      setSupabaseStatus('saved');
    } catch (err) {
      console.error('Error saving to Supabase:', err);
      setSupabaseStatus('error');
    }
  };

  const handleSendToSiigo = async () => {
    if (!extractedData) return;

    setIsSending(true);
    setSiigoResponse(null);
    setError(null);

    try {
      // Check if provider exists in our Supabase DB first to enrich data
      const provider = await searchProviderInSupabase(extractedData.idNumber);
      const enrichedData = {
        ...extractedData,
        providerNameFromDb: provider?.name,
        idNumberFromDb: provider?.identificacion
      };

      const response = await fetch('/api/siigo/create-document', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ extractedData: enrichedData }),
      });

      const result = await response.json();
      if (!response.ok) {
        let errorMessage = result.error || 'Error de Siigo';
        const detailMsg = result.details?.Errors?.[0]?.Message || result.details?.message || '';
        if (detailMsg) errorMessage += `: ${detailMsg}`;
        
        // Handle missing resources specifically
        if (result.missingResources && result.missingResources.length > 0) {
          errorMessage += ". Faltan los siguientes recursos en tu cuenta de Siigo: " + result.missingResources.join(", ");
        }
        
        // Log debug info to console for the user to see if they check devtools
        if (result.debug) {
          console.log("Siigo Debug Info:", result.debug);
        }
        
        throw new Error(errorMessage);
      }
      
      setSiigoResponse(result);
      setShowSuccessAlert(true);
      // Save to Supabase after successful Siigo creation
      await saveToSupabase(extractedData, result);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setIsSending(false);
    }
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
  };

  const reset = () => {
    setFile(null);
    setPreview(null);
    setExtractedData(null);
    setError(null);
    setSiigoResponse(null);
    setShowSuccessAlert(false);
  };

  return (
    <div className="min-h-screen bg-slate-50 py-12 px-4 sm:px-6 lg:px-8">
      <AnimatePresence>
        {showSuccessAlert && siigoResponse && (
          <motion.div
            initial={{ opacity: 0, y: -50 }}
            animate={{ opacity: 1, y: 20 }}
            exit={{ opacity: 0, y: -50 }}
            className="fixed top-0 left-1/2 -translate-x-1/2 z-[100] w-full max-w-md px-4"
          >
            <div className="bg-emerald-600 text-white p-4 rounded-2xl shadow-2xl flex items-center justify-between border border-emerald-500">
              <div className="flex items-center">
                <div className="bg-white/20 p-2 rounded-full mr-3">
                  <CheckCircle2 className="w-6 h-6" />
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-wider opacity-80">Documento Creado</p>
                  <p className="text-lg font-black tracking-tight">DS #{siigoResponse.documentNumber}</p>
                </div>
              </div>
              <button 
                onClick={() => setShowSuccessAlert(false)}
                className="p-2 hover:bg-white/10 rounded-full transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      <div className="max-w-4xl mx-auto">
        <header className="mb-12 text-center">
          <h1 className="text-4xl font-bold text-slate-900 tracking-tight mb-4">
            Documento Soporte Inteligente
          </h1>
        </header>

        <main className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          {/* Left Column: Upload & Preview */}
          <div className="space-y-6">
            <section className="bg-white border border-slate-100 rounded-2xl p-6 shadow-sm">
              <div className="flex items-center gap-2 mb-6">
                <Upload className="w-5 h-5 text-slate-400" />
                <h2 className="text-lg font-bold text-slate-800">Cargar Documento</h2>
              </div>
              
              {!file ? (
                <div
                  onDragOver={onDragOver}
                  onDragLeave={onDragLeave}
                  onDrop={onDrop}
                  onClick={() => fileInputRef.current?.click()}
                  className={`
                    relative border-2 border-dashed rounded-2xl p-12 text-center cursor-pointer transition-all group
                    ${dragActive ? 'border-emerald-500 bg-emerald-50' : 'border-slate-100 hover:border-emerald-400 hover:bg-emerald-50/30'}
                  `}
                >
                  <input
                    type="file"
                    ref={fileInputRef}
                    onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])}
                    className="hidden"
                    accept="image/*,.pdf"
                  />
                  <div className="bg-slate-50/50 p-5 rounded-full inline-block mb-6 group-hover:bg-emerald-100 transition-colors">
                    <Upload className="w-10 h-10 text-slate-400 group-hover:text-emerald-600" />
                  </div>
                  <p className="text-slate-600 font-bold text-lg mb-2 max-w-[280px] mx-auto leading-tight">
                    Suelta tu archivo aquí o haz clic para buscar
                  </p>
                  <p className="text-slate-400 text-sm font-medium">Soporta Imágenes (JPG, PNG) y PDF</p>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="relative aspect-[3/4] bg-white rounded-xl overflow-hidden border border-slate-200 shadow-sm">
                    {file.type.startsWith('image/') ? (
                      <img src={preview!} alt="Preview" className="w-full h-full object-contain" referrerPolicy="no-referrer" />
                    ) : (
                      <div className="flex flex-col items-center justify-center h-full text-slate-300 relative">
                        <FileText className="w-24 h-24 mb-6" strokeWidth={1.5} />
                        <div className="absolute bottom-6 left-0 right-0 px-6">
                          <p className="text-xs font-medium text-slate-400 text-center truncate">
                            {file.name}
                          </p>
                        </div>
                      </div>
                    )}
                    <button
                      onClick={reset}
                      className="absolute top-6 right-6 p-2.5 bg-slate-100/80 hover:bg-slate-200 text-slate-600 rounded-full transition-all shadow-sm backdrop-blur-sm"
                    >
                      <RefreshCcw className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              )}

              {error && (
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="mt-4 p-4 bg-red-50 border border-red-100 rounded-xl flex items-start text-red-700"
                >
                  <AlertCircle className="w-5 h-5 mr-3 shrink-0 mt-0.5" />
                  <p className="text-sm">{error}</p>
                </motion.div>
              )}
            </section>
          </div>

          {/* Right Column: Extracted Data */}
          <div className="space-y-6">
            <section className="glass-panel rounded-2xl p-6 min-h-[400px] flex flex-col">
              <div className="flex justify-between items-center mb-6">
                <h2 className="text-lg font-semibold flex items-center">
                  <CheckCircle2 className="w-5 h-5 mr-2 text-emerald-500" />
                  Datos Extraídos
                </h2>
                {extractedData && !isExtracting && (
                  <button 
                    onClick={handleProcess}
                    className="text-[10px] font-bold uppercase tracking-wider px-4 py-2 bg-emerald-500 text-white rounded-lg hover:bg-emerald-600 transition-colors flex items-center shadow-sm"
                  >
                    <RefreshCcw className="w-3 h-3 mr-2" />
                    PROCESAR
                  </button>
                )}
              </div>

              <AnimatePresence mode="wait">
                {!extractedData && !isExtracting ? (
                  <motion.div
                    key="empty"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="flex-1 flex flex-col items-center justify-center text-center text-slate-400 p-8"
                  >
                    <div className="w-16 h-16 bg-slate-50 rounded-full flex items-center justify-center mb-4">
                      <FileText className="w-8 h-8" />
                    </div>
                    <p>Los datos aparecerán aquí una vez procesado el documento.</p>
                  </motion.div>
                ) : isExtracting ? (
                  <motion.div
                    key="loading"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    className="flex-1 flex flex-col items-center justify-center space-y-4"
                  >
                    <div className="relative">
                      <div className="w-12 h-12 border-4 border-emerald-100 border-t-emerald-600 rounded-full animate-spin"></div>
                    </div>
                    <p className="text-slate-500 font-medium animate-pulse">Analizando documento con IA...</p>
                  </motion.div>
                ) : (
                  <motion.div
                    key="data"
                    initial={{ opacity: 0, x: 20 }}
                    animate={{ opacity: 1, x: 0 }}
                    className="space-y-4"
                  >
                    <DataField 
                      label="Nombre del Proveedor" 
                      value={extractedData!.clientName} 
                      onChange={(val) => updateExtractedData('clientName', val)}
                      onCopy={() => copyToClipboard(extractedData!.clientName)} 
                    />
                    <div className="grid grid-cols-2 gap-4">
                      <DataField 
                        label="Tipo ID Proveedor" 
                        value={extractedData!.idType} 
                        onChange={(val) => updateExtractedData('idType', val)}
                        onCopy={() => copyToClipboard(extractedData!.idType)} 
                      />
                      <DataField 
                        label="Número ID Proveedor" 
                        value={extractedData!.idNumber} 
                        onChange={(val) => updateExtractedData('idNumber', val)}
                        onCopy={() => copyToClipboard(extractedData!.idNumber)} 
                      />
                    </div>
                    <DataField 
                      label="Descripción / Producto" 
                      value={extractedData!.itemDescription} 
                      onChange={(val) => updateExtractedData('itemDescription', val)}
                      onCopy={() => copyToClipboard(extractedData!.itemDescription)} 
                    />
                    <div className="grid grid-cols-2 gap-4">
                      <DataField 
                        label="Factura #" 
                        value={extractedData!.sellerInvoiceNumber || ''} 
                        onChange={(val) => updateExtractedData('sellerInvoiceNumber', val)}
                        onCopy={() => copyToClipboard(extractedData!.sellerInvoiceNumber || '')} 
                      />
                      <DataField 
                        label="Monto Total" 
                        type="number"
                        value={extractedData!.amount} 
                        onChange={(val) => updateExtractedData('amount', parseFloat(val) || 0)}
                        onCopy={() => copyToClipboard(extractedData!.amount.toString())} 
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <DataField 
                        label="Cantidad" 
                        type="number"
                        value={extractedData!.quantity} 
                        onChange={(val) => updateExtractedData('quantity', parseFloat(val) || 0)}
                        onCopy={() => copyToClipboard(extractedData!.quantity.toString())} 
                      />
                      <DataField 
                        label="Precio Unitario" 
                        type="number"
                        value={extractedData!.unitPrice} 
                        onChange={(val) => updateExtractedData('unitPrice', parseFloat(val) || 0)}
                        onCopy={() => copyToClipboard(extractedData!.unitPrice.toString())} 
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <DataField 
                        label="Fecha" 
                        type="date"
                        value={extractedData!.date} 
                        onChange={(val) => updateExtractedData('date', val)}
                        onCopy={() => copyToClipboard(extractedData!.date)} 
                      />
                      <DataField 
                        label="Forma de Pago" 
                        value={extractedData!.paymentMethod} 
                        onChange={(val) => updateExtractedData('paymentMethod', val)}
                        onCopy={() => copyToClipboard(extractedData!.paymentMethod)} 
                      />
                    </div>

                    <div className="flex gap-2 pt-2">
                      {extractedData!.creditCardLastFour && (
                        <span className={`px-2 py-1 text-[10px] font-bold rounded-md uppercase tracking-wider flex items-center ${extractedData!.creditCardLastFour === '5405' ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                          TC: **** {extractedData!.creditCardLastFour}
                        </span>
                      )}
                    </div>

                    <div className="pt-6 mt-6 border-t border-slate-100">
                      <button 
                        onClick={handleSendToSiigo}
                        disabled={isSending}
                        className={`
                          w-full py-3 rounded-xl text-xs font-bold uppercase tracking-widest flex items-center justify-center transition-all
                          ${isSending ? 'bg-slate-400 cursor-not-allowed' : 'bg-emerald-600 text-white hover:bg-emerald-700 active:scale-[0.98] shadow-lg shadow-emerald-200'}
                        `}
                      >
                        {isSending ? (
                          <>
                            <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                            Conectando con Siigo...
                          </>
                        ) : (
                          <>
                            <ExternalLink className="w-4 h-4 mr-2" />
                            Enviar a Siigo Nube
                          </>
                        )}
                      </button>

                      {siigoResponse && (
                        <motion.div
                          initial={{ opacity: 0, scale: 0.95 }}
                          animate={{ opacity: 1, scale: 1 }}
                          className="mt-4 p-4 bg-emerald-50 border border-emerald-100 rounded-xl text-emerald-800 text-sm"
                        >
                          <div className="flex items-center mb-2">
                            <CheckCircle2 className="w-4 h-4 mr-2 text-emerald-600" />
                            <span className="font-bold">¡Éxito!</span>
                          </div>
                          <p className="font-semibold text-lg mb-1">DS #{siigoResponse.documentNumber}</p>
                          <p>{siigoResponse.message}</p>
                          <p className="text-[10px] mt-2 opacity-70">ID Interno: {siigoResponse.documentId}</p>
                        </motion.div>
                      )}
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </section>
          </div>
        </main>

        <footer className="mt-12 text-center text-slate-400 text-sm">
        </footer>
      </div>
    </div>
  );
}

function DataField({ 
  label, 
  value, 
  onCopy, 
  onChange,
  type = "text"
}: { 
  label: string, 
  value: string | number, 
  onCopy: () => void,
  onChange?: (val: string) => void,
  type?: string
}) {
  return (
    <div className="group relative">
      <label className="text-[9px] font-bold text-slate-400 uppercase tracking-wider mb-1.5 block">
        {label}
      </label>
      <div className="flex items-center justify-between bg-slate-50/80 border border-slate-100/50 rounded-lg group-hover:border-emerald-200/50 transition-all focus-within:border-emerald-500 focus-within:ring-1 focus-within:ring-emerald-500/20">
        <input
          type={type}
          value={value}
          onChange={(e) => onChange?.(e.target.value)}
          className="w-full bg-transparent p-3 text-slate-600 font-medium text-sm outline-none"
        />
        <button
          onClick={onCopy}
          className="p-1.5 text-slate-300 hover:text-emerald-500 hover:bg-emerald-50 rounded-md transition-all opacity-0 group-hover:opacity-100 mr-1"
        >
          <Copy className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
}
