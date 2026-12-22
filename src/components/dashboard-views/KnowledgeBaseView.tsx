// @ts-nocheck
import React, { useState, useEffect } from 'react';
import { useDashboardStore } from '../../lib/store';
import { dashboardFetch } from '../../lib/auth/dashboard-auth-headers';
import { dedupeKnowledgeImportUrls, knowledgeImportUrlRejectionReason } from '../../lib/knowledge/url-import-filter';

export default function KnowledgeBaseView() {
  const { chatbots, setChatbots, setMetrics, billingData } = useDashboardStore();
  const planTier = billingData?.planTier || 'foundation';
  const [crawlBotId, setCrawlBotId] = useState(chatbots.filter(b => b.id !== '00000000-0000-0000-0000-000000000000')[0]?.id || '');
  const [crawlUrl, setCrawlUrl] = useState('');
  const [ingestMode, setIngestMode] = useState<'url' | 'text' | 'file'>('url');
  
  // Text state
  const [rawTextSource, setRawTextSource] = useState('');
  const [rawTextContent, setRawTextContent] = useState('');
  
  // File state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const [isCrawling, setIsCrawling] = useState(false);
  const [crawlLogs, setCrawlLogs] = useState<string[]>([]);
  const [crawlResult, setCrawlResult] = useState<{ success: boolean; message: string } | null>(null);
  
  const [ingestedUrls, setIngestedUrls] = useState<any[]>([]);
  const [isLoadingUrls, setIsLoadingUrls] = useState(false);
  const [urlsError, setUrlsError] = useState<string | null>(null);
  const [quotaInfo, setQuotaInfo] = useState<{ limit: number; currentUsage: number; remaining: number } | null>(null);
  const [isDeletingAll, setIsDeletingAll] = useState(false);

  // Sitemap Discovery State
  const [discoveredSitemapUrls, setDiscoveredSitemapUrls] = useState<string[]>([]);
  const [selectedSitemapUrls, setSelectedSitemapUrls] = useState<Set<string>>(new Set());
  const [isDiscoveringSitemap, setIsDiscoveringSitemap] = useState(false);
  const [sitemapMessage, setSitemapMessage] = useState<{type: 'success'|'error'|'info', text: string} | null>(null);

  // Shopify Preflight State
  const [shopifyAnalysis, setShopifyAnalysis] = useState<any>(null);
  const [isShopifyPreflight, setIsShopifyPreflight] = useState(false);
  const [isShopifyExecuting, setIsShopifyExecuting] = useState(false);

  // Scheduled Crawling State
  const [crawlSchedule, setCrawlSchedule] = useState('none');
  const [isSavingSchedule, setIsSavingSchedule] = useState(false);

  // Chatbot Rules State
  const [rulesList, setRulesList] = useState<string[]>([]);
  const [newRuleInput, setNewRuleInput] = useState('');
  const [rulesInputMode, setRulesInputMode] = useState<'list' | 'text'>('list');
  const [bulkRulesText, setBulkRulesText] = useState('');
  const [isSavingRules, setIsSavingRules] = useState(false);
  const [isRulesSavedRecently, setIsRulesSavedRecently] = useState(false);
  const [rulesSavedMessage, setRulesSavedMessage] = useState<{ type: 'success' | 'error', text: string } | null>(null);

  const loadIngestedUrls = async (botId: string) => {
    if (!botId) return;
    setIsLoadingUrls(true);
    setUrlsError(null);
    try {
      const res = await dashboardFetch(`/api/ingest/urls?chatbotId=${encodeURIComponent(botId)}`);
      if (res.ok) {
        const data = await res.json();
        setIngestedUrls(data.urls || []);
        if (data.quota) {
          setQuotaInfo(data.quota);
        }
        if (setMetrics && typeof data.totalChunks === 'number') {
          setMetrics(prev => ({
            ...prev,
            chunksCount: data.quota?.currentUsage ?? data.totalChunks,
          }));
        }
        setUrlsError(null);
      } else {
        const errData = await res.json().catch(() => ({}));
        setUrlsError(errData.error || `Failed to load knowledge sources (${res.status})`);
        setIngestedUrls([]);
      }
    } catch (err: any) {
      console.error('Failed to load ingested urls:', err);
      setUrlsError(err.message || 'Network error while loading knowledge sources');
      setIngestedUrls([]);
    } finally {
      setIsLoadingUrls(false);
    }
  };

  useEffect(() => {
    const realBots = chatbots.filter(b => b.id !== '00000000-0000-0000-0000-000000000000');
    if (!crawlBotId && realBots.length > 0) {
      setCrawlBotId(realBots[0].id);
    }
  }, [chatbots, crawlBotId]);

  useEffect(() => {
    if (crawlBotId) {
      loadIngestedUrls(crawlBotId);
      const bot = chatbots.find(b => b.id === crawlBotId);
      if (bot) {
        const config = bot.configuration_json as any || {};
        setCrawlSchedule(config.crawl_schedule || 'none');

        // Parse Chatbot Rules
        const rules = config.chatbot_rules;
        let parsedRules: string[] = [];
        if (Array.isArray(rules)) {
          parsedRules = rules;
        } else if (typeof rules === 'string') {
          parsedRules = rules.split('\n').map(r => r.trim()).filter(Boolean);
        }
        setRulesList(parsedRules);
        setBulkRulesText(parsedRules.join('\n'));
      }
    } else {
      setIngestedUrls([]);
      setRulesList([]);
      setBulkRulesText('');
    }
    setRulesSavedMessage(null);
    setIsRulesSavedRecently(false);
  }, [crawlBotId, chatbots]);

  const handleAddRule = () => {
    if (!newRuleInput.trim()) return;
    const updated = [...rulesList, newRuleInput.trim()];
    setRulesList(updated);
    setBulkRulesText(updated.join('\n'));
    setNewRuleInput('');
  };

  const handleUpdateRuleItem = (index: number, val: string) => {
    const updated = [...rulesList];
    updated[index] = val;
    setRulesList(updated);
    setBulkRulesText(updated.filter(Boolean).join('\n'));
  };

  const handleDeleteRuleItem = (index: number) => {
    const updated = rulesList.filter((_, i) => i !== index);
    setRulesList(updated);
    setBulkRulesText(updated.join('\n'));
  };

  const handleBulkTextChange = (text: string) => {
    setBulkRulesText(text);
    const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
    setRulesList(lines);
  };

  const handleSaveRules = async () => {
    if (!crawlBotId) return;
    setIsSavingRules(true);
    setRulesSavedMessage(null);
    setIsRulesSavedRecently(false);
    try {
      const bot = chatbots.find(b => b.id === crawlBotId);
      const currentConfig = (bot?.configuration_json as any) || {};
      const finalRules = rulesInputMode === 'text' 
        ? bulkRulesText.split('\n').map(r => r.trim()).filter(Boolean)
        : rulesList.map(r => r.trim()).filter(Boolean);

      const newConfig = {
        ...currentConfig,
        chatbot_rules: finalRules
      };

      const res = await dashboardFetch(`/api/chatbots/${crawlBotId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ configuration_json: newConfig })
      });

      if (!res.ok) {
        throw new Error('Failed to save chatbot rules');
      }

      setChatbots(chatbots.map(b => b.id === crawlBotId ? { ...b, configuration_json: newConfig } : b));
      setRulesSavedMessage({ type: 'success', text: 'Chatbot rules saved successfully!' });
      setIsRulesSavedRecently(true);
      setTimeout(() => {
        setIsRulesSavedRecently(false);
      }, 3000);
    } catch (err: any) {
      console.error(err);
      setRulesSavedMessage({ type: 'error', text: err.message || 'Failed to save chatbot rules.' });
    } finally {
      setIsSavingRules(false);
    }
  };

  const handleSaveSchedule = async (schedule: string) => {
    setCrawlSchedule(schedule);
    
    // Limits
    const limit = (planTier === 'foundation' || planTier === 'base_tier' || planTier === 'basic') ? 5 : planTier === 'starter' ? 20 : planTier === 'pro' ? 100 : 500;
    if (schedule === 'daily' && ingestedUrls.length > limit) {
      alert(`Your active plan (${planTier}) limits daily rescanning to ${limit} URLs. Please remove some URLs, select a different frequency, or upgrade your plan.`);
      // We still update the UI, but we won't save it to the DB if it fails validation, so revert:
      const bot = chatbots.find(b => b.id === crawlBotId);
      setCrawlSchedule((bot?.configuration_json as any)?.crawl_schedule || 'none');
      return;
    }

    setIsSavingSchedule(true);
    try {
      const bot = chatbots.find(b => b.id === crawlBotId);
      const newConfig = { ...(bot?.configuration_json as any || {}), crawl_schedule: schedule };
      
      const res = await dashboardFetch(`/api/chatbots/${crawlBotId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ configuration_json: newConfig })
      });
      
      if (!res.ok) {
        throw new Error('Failed to save schedule');
      }
    } catch (err) {
      console.error(err);
      alert('Failed to save schedule settings.');
    }
    setIsSavingSchedule(false);
  };

  const handleDeleteAllKnowledge = async () => {
    if (!crawlBotId) return;
    if (!confirm('Are you sure you want to delete all knowledge items for this chatbot? This action cannot be undone.')) {
      return;
    }

    setIsDeletingAll(true);
    try {
      const res = await dashboardFetch(`/api/ingest/urls?chatbotId=${encodeURIComponent(crawlBotId)}&all=true`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setIngestedUrls([]);
        if (setMetrics) {
          setMetrics(prev => ({
            ...prev,
            chunksCount: Math.max(0, prev.chunksCount - (data.deletedCount || 0)),
          }));
        }
        await loadIngestedUrls(crawlBotId);
      } else {
        alert(data.error || 'Failed to delete all knowledge items.');
      }
    } catch (err: any) {
      console.error(err);
      alert('An error occurred while deleting all knowledge items.');
    } finally {
      setIsDeletingAll(false);
    }
  };

  const handleDeleteUrl = async (url: string) => {
    if (!crawlBotId || !confirm(`Are you sure you want to delete all knowledge items for ${url}?`)) return;
    
    try {
      const res = await dashboardFetch(`/api/ingest/urls?chatbotId=${encodeURIComponent(crawlBotId)}&sourceUrl=${encodeURIComponent(url)}`, {
        method: 'DELETE'
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const deletedItem = ingestedUrls.find(item => item.url === url);
        const deletedCount = data.deletedCount || deletedItem?.chunkCount || 0;
        if (setMetrics) {
          setMetrics(prev => ({
            ...prev,
            chunksCount: Math.max(0, prev.chunksCount - deletedCount)
          }));
        }
        setIngestedUrls(prev => prev.filter(item => item.url !== url));
        await loadIngestedUrls(crawlBotId);
      } else {
        alert(data.error || 'Failed to delete source from knowledge base.');
      }
    } catch (err) {
      console.error(err);
      alert('An error occurred during deletion.');
    }
  };

  const handleDiscoverSitemap = async () => {
    if (!crawlUrl.trim()) {
      setSitemapMessage({ type: 'error', text: 'Please enter a website URL first to discover its sitemap.' });
      return;
    }

    setIsDiscoveringSitemap(true);
    setSitemapMessage({ type: 'info', text: 'Searching for sitemap...' });
    setDiscoveredSitemapUrls([]);
    setSelectedSitemapUrls(new Set());

    try {
      const response = await dashboardFetch('/api/sitemap/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ websiteUrl: crawlUrl.trim() }),
      });

      const data = await response.json();

      if (response.ok && data.urls && data.urls.length > 0) {
        setDiscoveredSitemapUrls(data.urls);
        setSitemapMessage({ type: 'success', text: data.message || `Found ${data.urls.length} pages in sitemap!` });
        // Auto-select up to 5 URLs to help the user get started
        setSelectedSitemapUrls(new Set(data.urls.slice(0, 5)));
      } else {
        setSitemapMessage({ type: 'error', text: data.message || data.error || 'No sitemap found or no valid URLs extracted.' });
      }
    } catch (err: any) {
      console.error(err);
      setSitemapMessage({ type: 'error', text: 'An error occurred while discovering the sitemap.' });
    } finally {
      setIsDiscoveringSitemap(false);
    }
  };

  const sitemapSelectionMessage = (count: number) =>
    `Selected ${count} ${count === 1 ? 'page' : 'pages'}.`;

  const queueSelectedSitemapUrls = () => {
    const queuedUrls = Array.from(selectedSitemapUrls);
    if (queuedUrls.length === 0) return '';
    const queuedText = queuedUrls.join(', ');
    setCrawlUrl(queuedText);
    setDiscoveredSitemapUrls([]);
    setSelectedSitemapUrls(new Set());
    setSitemapMessage({
      type: 'info',
      text: `Queued ${queuedUrls.length} ${queuedUrls.length === 1 ? 'page' : 'pages'} for import.`,
    });
    return queuedText;
  };

  const handleToggleSitemapUrl = (url: string) => {
    const nextSet = new Set(selectedSitemapUrls);
    if (nextSet.has(url)) {
      nextSet.delete(url);
    } else {
      nextSet.add(url);
    }
    setSelectedSitemapUrls(nextSet);
    setSitemapMessage({ type: 'info', text: sitemapSelectionMessage(nextSet.size) });
  };

  const handleSelectAllSitemap = () => {
    // Arbitrary reasonable limit (e.g., 20) to prevent abuse if they just click "select all" on a huge site
    const limit = 20;
    const selectedCount = Math.min(limit, discoveredSitemapUrls.length);
    setSelectedSitemapUrls(new Set(discoveredSitemapUrls.slice(0, limit)));
    setSitemapMessage({ type: 'info', text: `Selected the first ${selectedCount} pages to respect reasonable ingestion limits.` });
  };

  const handleIngestSelectedSitemap = async () => {
    queueSelectedSitemapUrls();
  };


  const handleTriggerCrawl = async (e: React.FormEvent) => {
    e.preventDefault();
    const sitemapListShowing = discoveredSitemapUrls.length > 0 && selectedSitemapUrls.size > 0;
    const crawlSource = sitemapListShowing ? queueSelectedSitemapUrls() : crawlUrl;
    if (!crawlSource.trim() || !crawlBotId) return;

    const rawUrls = crawlSource.split(/[\s,]+/).map((u) => u.trim()).filter((u) => u);
    const urls = dedupeKnowledgeImportUrls(rawUrls);
    const skipped = rawUrls.length - urls.length;
    if (urls.length === 0) {
      setCrawlResult({
        success: false,
        message: rawUrls[0]
          ? knowledgeImportUrlRejectionReason(rawUrls[0]) || 'No importable URLs — skipped login, checkout, feeds, assets, and duplicates.'
          : 'Enter at least one website URL to import.',
      });
      return;
    }
    setIsCrawling(true);
    setCrawlResult(null);
    setCrawlLogs([
      `[System] Initialising scraper for ${urls.length} ${urls.length === 1 ? 'URL' : 'URLs'}...`,
      ...(skipped > 0 ? [`[System] Skipped ${skipped} blocked or duplicate URL(s).`] : []),
    ]);
    if (quotaInfo) {
      setCrawlLogs(prev => [...prev, `[System] Knowledge quota: ${quotaInfo.remaining} items remaining (${quotaInfo.currentUsage}/${quotaInfo.limit} used).`]);
    }

    let totalChunks = 0;
    let totalAlreadyCovered = 0;
    let hasError = false;

    // Shopify Preflight Check
    if (urls.length === 1 && !urls[0].includes('.html') && !urls[0].includes('.xml')) {
      try {
        const analyzeRes = await dashboardFetch('/api/ingest/shopify/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ storeUrl: urls[0], chatbotId: crawlBotId })
        });
        
        if (analyzeRes.ok) {
          const analysis = await analyzeRes.json();
          setShopifyAnalysis({ ...analysis, storeUrl: urls[0] });
          setIsShopifyPreflight(true);
          setIsCrawling(false);
          return;
        }
      } catch (e) {
        // Not a Shopify store or failed analysis, continue to normal scraping
      }
    }

    let previewNew = 0;
    let previewCovered = 0;
    for (let i = 0; i < urls.length; i++) {
      try {
        const previewRes = await dashboardFetch('/api/ingest/crawl', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: urls[i],
            chatbotId: crawlBotId,
            dryRun: true,
          }),
        });
        const preview = await previewRes.json();
        if (previewRes.ok) {
          previewNew += preview.wouldInsertCount || 0;
          previewCovered += preview.alreadyCoveredCount || 0;
        }
      } catch (previewErr) {
        console.warn('[Dashboard] Crawl preview failed:', previewErr);
      }
    }
    setCrawlLogs((prev) => [...prev, `[Preview] ${previewNew} new knowledge items, ${previewCovered} already covered (not charged).`]);

    for (let i = 0; i < urls.length; i++) {
      const currentUrl = urls[i];
      setCrawlLogs((prev) => [...prev, `[System] [${i+1}/${urls.length}] Crawling ${currentUrl}...`]);

      try {
        const response = await dashboardFetch('/api/ingest/crawl', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            url: currentUrl,
            chatbotId: crawlBotId,
          }),
        });

        const data = await response.json();

        if (response.ok) {
          const covered = data.alreadyCoveredCount || data.skippedDuplicateCount || 0;
          totalAlreadyCovered += covered;
          setCrawlLogs((prev) => [...prev, `[Supabase] Ingested ${data.chunksCount} new knowledge items from ${currentUrl} (${covered} already covered, not charged).`]);
          totalChunks += data.chunksCount;
        } else {
          hasError = true;
          setCrawlLogs((prev) => [...prev, `[Error] Failed to crawl ${currentUrl}: ${data.error || 'Unknown error'}`]);
        }
      } catch (err: any) {
        hasError = true;
        console.warn(`[Dashboard] Ingestion failed for ${currentUrl}:`, err.message || err);
        setCrawlLogs((prev) => [...prev, `[Error] Failed to crawl ${currentUrl}: ${err.message || err}`]);
      }
    }

    if (totalChunks > 0 || !hasError) {
      loadIngestedUrls(crawlBotId);
    }

    if (!hasError) {
      setCrawlLogs((prev) => [...prev, `[Success] Batch crawl finished! ${totalChunks} new knowledge items, ${totalAlreadyCovered} already covered (not charged).`]);
      setCrawlResult({
        success: true,
        message: `${totalChunks} new knowledge items, ${totalAlreadyCovered} already covered (not charged).`,
      });
      setMetrics(prev => ({
        ...prev,
        chunksCount: prev.chunksCount + totalChunks,
      }));
      setCrawlUrl('');
      // Reload the URLs list to reflect new data
      loadIngestedUrls(crawlBotId);
    } else {
      setCrawlResult({
        success: false,
        message: `Crawling finished with errors. Ingested ${totalChunks} knowledge items. See logs.`,
      });
    }

    setIsCrawling(false);
  };


  const handleTriggerText = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawTextContent.trim() || !rawTextSource.trim() || !crawlBotId) return;

    setIsCrawling(true);
    setCrawlResult(null);
    setCrawlLogs([`[System] Initializing text ingestion...`]);

    try {
      const response = await dashboardFetch('/api/ingest/text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: rawTextContent,
          sourceName: rawTextSource,
          chatbotId: crawlBotId,
        }),
      });

      const data = await response.json();
      if (response.ok) {
        setCrawlLogs((prev) => [...prev, `[Success] ${data.message || `Ingested ${data.chunksCount} knowledge items from text.`}`]);
        setCrawlResult({ success: true, message: data.message });
        setMetrics(prev => ({ ...prev, chunksCount: prev.chunksCount + data.chunksCount }));
        setRawTextContent('');
        setRawTextSource('');
        loadIngestedUrls(crawlBotId);
      } else {
        setCrawlLogs((prev) => [...prev, `[Error] ${data.error}`]);
        setCrawlResult({ success: false, message: data.error });
      }
    } catch (err: any) {
      setCrawlLogs((prev) => [...prev, `[Error] ${err.message}`]);
      setCrawlResult({ success: false, message: err.message });
    }
    setIsCrawling(false);
  };

  const handleTriggerFile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || !crawlBotId) return;

    if (selectedFile.size > 20 * 1024 * 1024) {
      alert('File exceeds the 20MB limit. Please upload a smaller file.');
      return;
    }

    setIsCrawling(true);
    setCrawlResult(null);
    setCrawlLogs([`[System] Initializing file upload for ${selectedFile.name}...`]);

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('chatbotId', crawlBotId);

      const response = await dashboardFetch('/api/ingest/file', {
        method: 'POST',
        body: formData,
      });

      const rawText = await response.text().catch(() => '');
      let data;
      try {
        data = JSON.parse(rawText);
      } catch (e) {
        data = { error: `Server error (${response.status} ${response.statusText || 'Internal Error'}): ${rawText.slice(0, 200) || 'Server returned non-JSON response'}` };
      }

      if (response.ok && data.success) {
        setCrawlLogs((prev) => [...prev, `[Success] ${data.message || `Ingested ${data.chunksCount} knowledge items from file.`}`]);
        setCrawlResult({ success: true, message: data.message });
        setMetrics(prev => ({ ...prev, chunksCount: prev.chunksCount + data.chunksCount }));
        setSelectedFile(null);
        loadIngestedUrls(crawlBotId);
      } else {
        const errorMsg = data.error || 'File ingestion failed';
        setCrawlLogs((prev) => [...prev, `[Error] ${errorMsg}`]);
        setCrawlResult({ success: false, message: errorMsg });
      }
    } catch (err: any) {
      setCrawlLogs((prev) => [...prev, `[Error] ${err.message}`]);
      setCrawlResult({ success: false, message: err.message });
    }
    setIsCrawling(false);
  };

  const applyShopifyEvent = (data) => {
    if (data.type === 'status') {
      setCrawlLogs(prev => [...prev, `[Status] ${data.message}`]);
    } else if (data.type === 'progress') {
      setCrawlLogs(prev => [...prev, `[Progress] ${data.message} (${data.current}/${data.total})`]);
    } else if (data.type === 'warning') {
      setCrawlLogs(prev => [...prev, `[Warning] ${data.message}`]);
    } else if (data.type === 'complete') {
      setCrawlLogs(prev => [...prev, `[Success] ${data.message}`]);
      setCrawlResult({ success: true, message: data.message });
      loadIngestedUrls(crawlBotId);
    } else if (data.type === 'error') {
      setCrawlLogs(prev => [...prev, `[Error] ${data.message}`]);
      setCrawlResult({ success: false, message: data.message });
    }
  };

  const handleExecuteShopify = async () => {
    if (!shopifyAnalysis) return;

    setIsShopifyPreflight(false);
    setIsShopifyExecuting(true);
    setCrawlLogs([`[System] Initializing Shopify Ingestion Engine for ${shopifyAnalysis.storeUrl}...`]);
    setCrawlResult(null);

    const sseUrl = `/api/ingest/shopify/execute?storeUrl=${encodeURIComponent(shopifyAnalysis.storeUrl)}&chatbotId=${encodeURIComponent(crawlBotId)}`;

    try {
      // EventSource cannot set Authorization. fetch carries the fresh Bearer
      // token; the route still speaks server-sent events.
      const response = await dashboardFetch(sseUrl);
      if (!response.ok || !response.body) {
        const message = `Shopify ingestion failed (${response.status})`;
        setCrawlLogs(prev => [...prev, `[Error] ${message}`]);
        setCrawlResult({ success: false, message });
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';
        for (const part of parts) {
          const dataLine = part.split('\n').find((line) => line.startsWith('data:'));
          if (!dataLine) continue;
          try {
            applyShopifyEvent(JSON.parse(dataLine.slice(5).trim()));
          } catch (e) {
            // ignore JSON parse error
          }
        }
      }
    } catch (err) {
      console.error('SSE Error:', err);
      setCrawlLogs(prev => [...prev, `[System] Connection lost or closed unexpectedly.`]);
    } finally {
      setIsShopifyExecuting(false);
    }
  };

  return (
    <>
          
            <div className="bg-[var(--awb-color1)] border border-[var(--awb-color3)] p-6 rounded-2xl shadow-xl space-y-6">
              <div>
                <h3 className="text-lg font-bold text-[var(--awb-color8)]">Add Knowledge to Chatbot</h3>
                <p className="text-xs text-[var(--awb-color6)] mt-0.5">Teach your assistant by adding website pages, documents, or salon policy information.</p>
              </div>

              {!isShopifyPreflight ? (
              <form onSubmit={ingestMode === 'url' ? handleTriggerCrawl : ingestMode === 'text' ? handleTriggerText : handleTriggerFile} className="space-y-4">
                <div className={`grid grid-cols-1 ${ingestMode === 'url' ? 'md:grid-cols-3' : 'md:grid-cols-2'} gap-4`}>
                  <div className="md:col-span-1">
                    <label className="block text-xs font-semibold text-[var(--awb-color6)] mb-1.5">Target Chatbot</label>
                    <select
                      value={crawlBotId}
                      onChange={(e) => setCrawlBotId(e.target.value)}
                      className="w-full bg-white border border-[#f2f3f5] rounded-xl px-3.5 py-2.5 text-sm text-[var(--awb-color8)] focus:outline-none focus:ring-1 focus:ring-indigo-500"
                      required
                    >
                      <option value="" disabled>Select chatbot...</option>
                      {chatbots.filter(b => b.id !== 'global' && b.id !== '00000000-0000-0000-0000-000000000000').map((bot) => (
                        <option key={bot.id} value={bot.id}>
                          {bot.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {ingestMode === 'url' && (
                    <div className="md:col-span-1">
                      <label className="block text-xs font-semibold text-[var(--awb-color6)] mb-1.5">Rescan Frequency</label>
                      <select
                        value={crawlSchedule}
                        onChange={(e) => handleSaveSchedule(e.target.value)}
                        disabled={isSavingSchedule}
                        className="w-full bg-white border border-[#f2f3f5] rounded-xl px-3.5 py-2.5 text-sm text-[var(--awb-color8)] focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:opacity-50"
                      >
                        <option value="none">Never (Manual Only)</option>
                        <option value="daily">Daily</option>
                        <option value="weekly">Weekly</option>
                        <option value="biweekly">Every 2 Weeks</option>
                      </select>
                    </div>
                  )}
                  <div className="md:col-span-1">
                    <label className="block text-xs font-semibold text-[var(--awb-color6)] mb-1.5">Source Type</label>
                    <div className="flex bg-[var(--awb-color1)] text-[var(--awb-color8)] border-[var(--awb-color3)] rounded-xl border border-[var(--awb-color3)] overflow-hidden">
                      <button type="button" onClick={() => setIngestMode('url')} className={`flex-1 py-2.5 text-xs font-semibold ${ingestMode === 'url' ? 'bg-[#198fd9] text-white font-semibold rounded-[4px] px-[29px] py-[13px]/20 text-[var(--awb-color5)]' : 'text-[var(--awb-color6)] hover:bg-white/5'}`}>URL</button>
                      <button type="button" onClick={() => setIngestMode('text')} className={`flex-1 py-2.5 text-xs font-semibold border-l border-[var(--awb-color3)] ${ingestMode === 'text' ? 'bg-[#198fd9] text-white font-semibold rounded-[4px] px-[29px] py-[13px]/20 text-[var(--awb-color5)]' : 'text-[var(--awb-color6)] hover:bg-white/5'}`}>Text</button>
                      <button type="button" onClick={() => setIngestMode('file')} className={`flex-1 py-2.5 text-xs font-semibold border-l border-[var(--awb-color3)] ${ingestMode === 'file' ? 'bg-[#198fd9] text-white font-semibold rounded-[4px] px-[29px] py-[13px]/20 text-[var(--awb-color5)]' : 'text-[var(--awb-color6)] hover:bg-white/5'}`}>File</button>
                    </div>
                  </div>

                  {ingestMode !== 'url' && (
                    <div className="md:col-span-2 flex items-center gap-2 p-3 bg-blue-500/10 border border-blue-500/20 rounded-xl text-xs text-blue-700">
                      <svg className="w-4 h-4 shrink-0 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"></path></svg>
                      <span><strong>Static Source:</strong> {ingestMode === 'text' ? 'Raw text snippets' : 'Uploaded documents'} are static. If your source material changes, re-submit it to refresh your assistant&apos;s knowledge. (Automated recurring rescans are exclusively available for live URLs).</span>
                    </div>
                  )}
                  
                  {ingestMode === 'url' && (
                    <div className="md:col-span-3">
                      <div className="flex justify-between items-end mb-1.5">
                        <label className="block text-xs font-semibold text-[var(--awb-color6)]">Website URLs to Scrape (comma or space separated)</label>
                        <button 
                          type="button" 
                          onClick={handleDiscoverSitemap}
                          disabled={isDiscoveringSitemap || !crawlUrl.trim()}
                          className="text-xs text-[var(--awb-color5)] hover:text-[var(--awb-color5)] font-medium disabled:opacity-50"
                        >
                          {isDiscoveringSitemap ? 'Searching...' : '🔍 Discover Sitemap'}
                        </button>
                      </div>
                      <textarea
                        placeholder="https://example.com/about, https://example.com/pricing"
                        value={crawlUrl}
                        onChange={(e) => setCrawlUrl(e.target.value)}
                        className="w-full bg-white border border-[#f2f3f5] rounded-xl px-3.5 py-2 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500 text-[var(--awb-color8)] min-h-[42px] resize-y"
                        required={selectedSitemapUrls.size === 0}
                        rows={2}
                      />
                      
                      {sitemapMessage && (
                        <div className={`mt-2 p-2 rounded text-xs font-medium ${
                          sitemapMessage.type === 'success' ? 'bg-emerald-500/10 text-emerald-800' :
                          sitemapMessage.type === 'error' ? 'bg-red-500/10 text-red-400' :
                          'bg-[#198fd9] text-white font-semibold rounded-[4px] px-[29px] py-[13px]/10 text-[var(--awb-color5)]'
                        }`}>
                          {sitemapMessage.text}
                        </div>
                      )}
                    </div>
                  )}

                  {ingestMode === 'text' && (
                    <div className="md:col-span-2 space-y-4">
                      <div>
                        <label className="block text-xs font-semibold text-[var(--awb-color6)] mb-1.5">Source Name / Title</label>
                        <input
                          type="text"
                          value={rawTextSource}
                          onChange={(e) => setRawTextSource(e.target.value)}
                          placeholder="e.g. Employee Handbook"
                          className="w-full bg-white border border-[#f2f3f5] rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500 text-[var(--awb-color8)]"
                          required
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-[var(--awb-color6)] mb-1.5">Raw Text Content</label>
                        <textarea
                          value={rawTextContent}
                          onChange={(e) => setRawTextContent(e.target.value)}
                          placeholder="Paste your text content here..."
                          className="w-full bg-white border border-[#f2f3f5] rounded-xl px-3.5 py-2.5 text-sm focus:outline-none focus:ring-1 focus:ring-indigo-500 text-[var(--awb-color8)] min-h-[150px] resize-y styleflo-scrollbar"
                          required
                        />
                      </div>
                    </div>
                  )}

                  {ingestMode === 'file' && (
                    <div className="md:col-span-2">
                      <label className="block text-xs font-semibold text-[var(--awb-color6)] mb-1.5">Upload File (PDF, DOCX, CSV, TXT, Markdown, JSON, max 20MB)</label>
                      <div className="flex flex-col sm:flex-row items-start sm:items-center gap-4 w-full">
                        <label className="w-full sm:flex-1 sm:max-w-sm flex items-center justify-center px-4 py-6 bg-[var(--awb-color1)] text-[var(--awb-color8)] border-2 border-dashed border-[var(--awb-color3)] rounded-xl cursor-pointer hover:border-[#198fd9] hover:bg-[#198fd9]/5 transition-colors">
                          <div className="space-y-1 text-center">
                            <svg className="mx-auto h-8 w-8 text-[var(--awb-color6)]" stroke="currentColor" fill="none" viewBox="0 0 48 48" aria-hidden="true">
                              <path d="M28 8H12a4 4 0 00-4 4v20m32-12v8m0 0v8a4 4 0 01-4 4H12a4 4 0 01-4-4v-4m32-4l-3.172-3.172a4 4 0 00-5.656 0L28 28M8 32l9.172-9.172a4 4 0 015.656 0L28 28m0 0l4 4m4-24h8m-4-4v8m-12 4h.02" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                            <div className="text-sm text-[var(--awb-color6)]">
                              <span className="text-[#198fd9] font-semibold focus-within:outline-none focus-within:ring-2 focus-within:ring-[#198fd9] focus-within:ring-offset-2">Upload a file</span>
                              <p className="pl-1 text-xs">or drag and drop</p>
                            </div>
                            <p className="text-xs text-[var(--awb-color6)]">PDF, DOCX, CSV, TXT, MD, JSON up to 20MB</p>
                          </div>
                          <input 
                            type="file" 
                            className="hidden" 
                            accept=".pdf,.txt,.docx,.doc,.csv,.tsv,.md,.markdown,.json,.html,.xml"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) {
                                if (file.size > 20 * 1024 * 1024) {
                                  alert('File exceeds 20MB limit.');
                                } else {
                                  setSelectedFile(file);
                                }
                              }
                            }} 
                          />
                        </label>
                        {selectedFile && (
                          <div className="w-full sm:flex-1 bg-[var(--awb-color1)] text-[var(--awb-color8)] border border-emerald-500/50 p-3 rounded-xl flex items-center justify-between shadow-sm">
                            <div className="flex flex-col min-w-0 pr-2">
                              <span className="text-sm font-semibold text-emerald-800 truncate">{selectedFile.name}</span>
                              <span className="text-xs text-[var(--awb-color6)]">{(selectedFile.size / 1024).toFixed(1)} KB</span>
                            </div>
                            <button type="button" onClick={() => setSelectedFile(null)} className="text-[var(--awb-color6)] hover:text-red-500 p-1 shrink-0">
                              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"></path></svg>
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Sitemap Selection UI */}
                {discoveredSitemapUrls.length > 0 && (
                  <div className="mt-4 p-4 border border-indigo-500/30 bg-[#198fd9] text-white font-semibold rounded-[4px] px-[29px] py-[13px]/5 rounded-xl space-y-4">
                    <div className="flex items-center justify-between">
                      <h4 className="text-sm font-semibold text-[var(--awb-color8)]">Select Pages to Ingest</h4>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={handleSelectAllSitemap}
                          className="text-xs px-3 py-1.5 bg-[var(--awb-color2)] text-[var(--awb-color8)] hover:bg-gray-700 text-gray-200 rounded-lg transition-colors"
                        >
                          Select Up To 20
                        </button>
                        <button
                          type="button"
                          onClick={handleIngestSelectedSitemap}
                          disabled={selectedSitemapUrls.size === 0}
                          className="text-xs px-3 py-1.5 bg-[#198fd9] text-white font-semibold rounded-[4px] px-[29px] py-[13px] hover:bg-[#198fd9] text-white font-semibold rounded-[4px] px-[29px] py-[13px] text-[var(--awb-color8)] rounded-lg transition-colors disabled:opacity-50"
                        >
                          Add Selected to Queue ({selectedSitemapUrls.size})
                        </button>
                      </div>
                    </div>
                    
                    <div className="max-h-60 overflow-y-auto space-y-1 styleflo-scrollbar pr-2">
                      {discoveredSitemapUrls.map(url => (
                        <label key={url} className="flex items-start gap-3 p-2 hover:bg-white/5 rounded-lg cursor-pointer transition-colors group">
                          <input 
                            type="checkbox" 
                            checked={selectedSitemapUrls.has(url)}
                            onChange={() => handleToggleSitemapUrl(url)}
                            className="mt-0.5 rounded border-gray-600 text-indigo-500 focus:ring-indigo-500 bg-[var(--awb-color1)] w-4 h-4"
                          />
                          <span className="text-sm text-[var(--awb-color7)] break-all group-hover:text-[var(--awb-color8)] transition-colors">{url}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                )}
                <button
                  type="submit"
                  disabled={isCrawling || !crawlBotId || (ingestMode === 'url' ? (!crawlUrl.trim() && selectedSitemapUrls.size === 0) : ingestMode === 'text' ? (!rawTextContent || !rawTextSource) : !selectedFile)}
                  className="bg-[#198fd9] text-white font-semibold rounded-[4px] px-[29px] py-[13px] hover:bg-[#198fd9] text-white font-semibold rounded-[4px] px-[29px] py-[13px] text-[var(--awb-color8)] text-sm font-semibold py-2 px-5 rounded-xl shadow-lg shadow-indigo-500/10 transition-colors disabled:opacity-50"
                >
                  {isCrawling || isShopifyExecuting ? 'Updating...' : ingestMode === 'url' ? 'Update Knowledge' : ingestMode === 'text' ? 'Add Text to Knowledge' : 'Upload Document'}
                </button>
              </form>
              ) : (
                <div className="bg-[var(--awb-color1)] text-[var(--awb-color8)] border-[var(--awb-color3)] p-6 rounded-2xl border border-[var(--awb-color3)] space-y-4">
                  <h4 className="text-sm font-bold text-[var(--awb-color8)]">🛍️ Shopify Store Detected</h4>
                  <p className="text-sm text-[var(--awb-color6)] leading-relaxed">
                    We found a structured Shopify catalog at <strong className="text-gray-200">{shopifyAnalysis?.storeUrl}</strong>.
                    <br/>
                    Total Products: <span className="text-[var(--awb-color8)] font-mono">{shopifyAnalysis?.totalProducts}</span> <br/>
                    Estimated Knowledge Items Required: <span className="text-[var(--awb-color8)] font-mono">{shopifyAnalysis?.estimatedChunks}</span>
                  </p>
                  
                  {shopifyAnalysis?.willHitLimit && (
                    <div className="bg-orange-500/10 border border-orange-500/30 p-4 rounded-xl mt-2">
                      <p className="text-xs font-bold text-orange-400 mb-1">⚠️ Data Limit Warning</p>
                      <p className="text-xs text-orange-300">
                        {shopifyAnalysis.limitError || `This store has more products than your current plan allows. We will ingest as much data as possible up to your limit of ${shopifyAnalysis.limitLimit} knowledge items. Please upgrade your plan to capture the entire store.`}
                      </p>
                    </div>
                  )}

                  <div className="flex gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setIsShopifyPreflight(false)}
                      className="px-4 py-2 text-xs font-semibold text-[var(--awb-color7)] hover:text-[var(--awb-color8)] transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleExecuteShopify}
                      className="px-5 py-2 bg-[#198fd9] text-white font-semibold rounded-[4px] px-[29px] py-[13px] hover:bg-[#198fd9] text-white font-semibold rounded-[4px] px-[29px] py-[13px] text-[var(--awb-color8)] text-xs font-semibold rounded-xl shadow-lg shadow-indigo-500/20 transition-colors"
                    >
                      {shopifyAnalysis?.willHitLimit ? 'Proceed with Reduced Data' : 'Start Shopify Ingestion'}
                    </button>
                  </div>
                </div>
              )}

              {/* Crawler Log Screen */}
              {crawlLogs.length > 0 && (
                <div className="space-y-2 mt-6">
                  <label className="block text-xs font-semibold text-[var(--awb-color6)]">Scraper Console Output:</label>
                  <div className="p-4 bg-white border border-[#f2f3f5] rounded-2xl font-mono text-xs text-[var(--awb-color7)] h-48 overflow-y-auto space-y-1.5 styleflo-scrollbar">
                    {crawlLogs.map((log, i) => (
                      <div key={i} className={
                        log.startsWith('[Error]') ? 'text-red-400' :
                        log.startsWith('[Success]') ? 'text-emerald-800 font-semibold' :
                        log.startsWith('[System]') ? 'text-[var(--awb-color5)]' : 'text-[var(--awb-color7)]'
                      }>
                        {log}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Crawl Result Status Alert */}
              {crawlResult && (
                <div className={`p-4 rounded-xl border text-sm ${
                  crawlResult.success
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900/40 border-emerald-500/30 text-emerald-200'
                    : 'bg-red-950/40 border-red-500/30 text-red-200'
                }`}>
                  {crawlResult.message}
                </div>
              )}
            </div>

            {/* Chatbot Rules & Business Directives Section */}
            <div className="bg-[var(--awb-color1)] border border-[var(--awb-color3)] p-6 rounded-2xl shadow-xl space-y-6">
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h3 className="text-lg font-bold text-[var(--awb-color8)] flex items-center gap-2">
                    <svg className="w-5 h-5 text-[#198fd9]" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4" />
                    </svg>
                    Chatbot Rules & Directives
                  </h3>
                  <p className="text-xs text-[var(--awb-color6)] mt-0.5">
                    Define specific business instructions, guidelines, and constraints for this chatbot. The chatbot will strictly adhere to these rules in all responses.
                  </p>
                </div>
                <div className="flex bg-[var(--awb-color1)] text-[var(--awb-color8)] border border-[var(--awb-color3)] rounded-xl overflow-hidden self-start md:self-auto shrink-0">
                  <button
                    type="button"
                    onClick={() => setRulesInputMode('list')}
                    className={`py-1.5 px-3.5 text-xs font-semibold ${rulesInputMode === 'list' ? 'bg-[#198fd9] text-white' : 'text-[var(--awb-color6)] hover:bg-white/5'}`}
                  >
                    List View
                  </button>
                  <button
                    type="button"
                    onClick={() => setRulesInputMode('text')}
                    className={`py-1.5 px-3.5 text-xs font-semibold border-l border-[var(--awb-color3)] ${rulesInputMode === 'text' ? 'bg-[#198fd9] text-white' : 'text-[var(--awb-color6)] hover:bg-white/5'}`}
                  >
                    Text Area View
                  </button>
                </div>
              </div>

              {rulesInputMode === 'list' ? (
                <div className="space-y-4">
                  {rulesList.length === 0 ? (
                    <div className="text-xs text-[var(--awb-color6)] italic py-2">
                      No custom rules added yet for this chatbot. Add your business instructions below.
                    </div>
                  ) : (
                    <div className="space-y-2.5 max-h-80 overflow-y-auto styleflo-scrollbar pr-1">
                      {rulesList.map((rule, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <span className="text-xs font-mono font-bold text-[var(--awb-color5)] w-6 text-right shrink-0">
                            #{idx + 1}
                          </span>
                          <input
                            type="text"
                            value={rule}
                            onChange={(e) => handleUpdateRuleItem(idx, e.target.value)}
                            placeholder="Enter business rule or constraint..."
                            className="flex-1 min-w-0 bg-white border border-[#f2f3f5] rounded-xl px-3.5 py-2 text-sm text-[var(--awb-color8)] focus:outline-none focus:ring-1 focus:ring-indigo-500"
                          />
                          <button
                            type="button"
                            onClick={() => handleDeleteRuleItem(idx)}
                            className="p-2 text-gray-400 hover:text-red-400 hover:bg-white/5 rounded-lg transition-colors shrink-0"
                            title="Delete rule"
                          >
                            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                            </svg>
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row gap-2 pt-2">
                    <input
                      type="text"
                      value={newRuleInput}
                      onChange={(e) => setNewRuleInput(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleAddRule(); } }}
                      placeholder="e.g. Skin patch tests must be booked 48 hours prior to colour appointments"
                      className="flex-1 min-w-0 w-full bg-white border border-[#f2f3f5] rounded-xl px-3.5 py-2 text-sm text-[var(--awb-color8)] focus:outline-none focus:ring-1 focus:ring-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={handleAddRule}
                      disabled={!newRuleInput.trim()}
                      className="w-full sm:w-auto bg-[#198fd9] text-white font-semibold text-xs px-4 py-2 rounded-xl hover:bg-[#167bbd] disabled:opacity-50 transition-colors shrink-0 flex items-center justify-center gap-1"
                    >
                      <span>+</span> Add Rule
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-[var(--awb-color6)]">
                    All Chatbot Rules (One rule per line)
                  </label>
                  <textarea
                    value={bulkRulesText}
                    onChange={(e) => handleBulkTextChange(e.target.value)}
                    placeholder="Rule 1: Always check stylist availability before confirming appointments&#10;Rule 2: Never disclose private colleague phone numbers&#10;Rule 3: Enquiries regarding wedding hair packages should be directed to the salon manager"
                    rows={6}
                    className="w-full bg-white border border-[#f2f3f5] rounded-xl px-3.5 py-2.5 text-sm text-[var(--awb-color8)] focus:outline-none focus:ring-1 focus:ring-indigo-500 min-h-[140px] resize-y styleflo-scrollbar"
                  />
                </div>
              )}

              {rulesSavedMessage && (
                <div className={`p-3 rounded-xl border text-xs font-semibold flex items-center gap-2 ${
                  rulesSavedMessage.type === 'success'
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                    : 'bg-red-500/10 border-red-500/30 text-red-400'
                }`}>
                  <span>{rulesSavedMessage.type === 'success' ? '✓' : '⚠️'}</span>
                  <span>{rulesSavedMessage.text}</span>
                </div>
              )}

              <div className="flex items-center justify-between pt-2 border-t border-[var(--awb-color3)]">
                <span className="text-xs text-[var(--awb-color6)]">
                  {rulesList.length} {rulesList.length === 1 ? 'rule' : 'rules'} active
                </span>

                <button
                  type="button"
                  onClick={handleSaveRules}
                  disabled={isSavingRules || !crawlBotId}
                  className={`font-semibold text-xs px-5 py-2.5 rounded-xl transition-all shadow-md flex items-center gap-2 ${
                    isRulesSavedRecently 
                      ? 'bg-emerald-600 text-white' 
                      : 'bg-[#198fd9] hover:bg-[#167bbd] text-white disabled:opacity-50'
                  }`}
                >
                  {isSavingRules ? (
                    'Saving Rules...'
                  ) : isRulesSavedRecently ? (
                    '✓ Rules Saved!'
                  ) : (
                    'Save Chatbot Rules'
                  )}
                </button>
              </div>
            </div>

            {/* Ingested URLs List */}
            <div className="bg-[var(--awb-color1)] border border-[var(--awb-color3)] p-6 rounded-2xl shadow-xl space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h3 className="text-lg font-bold text-[var(--awb-color8)]">Learned Pages & Sources</h3>
                  <p className="text-xs text-[var(--awb-color6)] mt-0.5">Manage the websites and content already loaded into this chatbot's knowledge base.</p>
                </div>
                <div className="flex items-center gap-3">
                  {quotaInfo && (
                    <span className="text-xs font-semibold px-2.5 py-1 rounded-lg bg-[var(--awb-color2)] text-[var(--awb-color7)] border border-[var(--awb-color3)]">
                      {quotaInfo.currentUsage} / {quotaInfo.limit} items used ({quotaInfo.remaining} remaining)
                    </span>
                  )}
                  {ingestedUrls.length > 0 && (
                    <button
                      type="button"
                      onClick={handleDeleteAllKnowledge}
                      disabled={isDeletingAll || isLoadingUrls}
                      className="text-xs font-semibold px-3 py-1.5 rounded-lg text-red-500 hover:text-red-600 hover:bg-red-50 border border-red-200 transition-colors disabled:opacity-50"
                    >
                      {isDeletingAll ? 'Deleting All...' : 'Delete All Knowledge'}
                    </button>
                  )}
                </div>
              </div>

              {isLoadingUrls ? (
                <div className="text-sm text-[var(--awb-color6)] py-4">Loading sources...</div>
              ) : urlsError ? (
                <div className="p-4 rounded-xl border border-red-200 bg-red-50 text-red-700 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">{urlsError}</span>
                    <button
                      type="button"
                      onClick={() => loadIngestedUrls(crawlBotId)}
                      className="px-3 py-1 bg-red-100 hover:bg-red-200 text-red-800 rounded-lg text-xs font-semibold transition-colors"
                    >
                      Retry
                    </button>
                  </div>
                </div>
              ) : ingestedUrls.length === 0 ? (
                <div className="text-sm text-[var(--awb-color6)] py-4">No sources ingested yet for this chatbot.</div>
              ) : (
                <div className="space-y-2">
                  {ingestedUrls.map((item, idx) => (
                    <div key={idx} className="flex items-center justify-between p-3 bg-white border border-[#f2f3f5] rounded-xl">
                      <div className="flex-1 min-w-0 pr-4">
                        <div className="flex items-center gap-2">
                          <span className={`text-[10px] uppercase font-bold px-1.5 py-0.5 rounded ${
                            item.sourceType === 'url' ? 'bg-blue-100 text-blue-700' :
                            item.sourceType === 'text' ? 'bg-amber-100 text-amber-700' :
                            'bg-emerald-100 text-emerald-700'
                          }`}>
                            {item.sourceType === 'url' ? 'Web Page' : item.sourceType === 'text' ? 'Raw Text' : 'Document'}
                          </span>
                          <p className="text-sm font-medium text-gray-900 truncate" title={item.url}>
                            {item.title || item.url}
                          </p>
                        </div>
                        {item.title && item.title !== item.url && (
                          <p className="text-xs text-[var(--awb-color6)] truncate mt-0.5" title={item.url}>
                            {item.url}
                          </p>
                        )}
                        <p className="text-xs text-[var(--awb-color6)] mt-0.5">
                          {item.chunkCount} {item.chunkCount === 1 ? 'item' : 'items'} &bull; Last updated {new Date(item.latestDate).toLocaleDateString('en-GB')}
                        </p>
                      </div>
                      <button
                        onClick={() => handleDeleteUrl(item.url)}
                        className="p-1.5 text-[var(--awb-color6)] hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors shrink-0"
                        title="Delete source"
                      >
                        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                        </svg>
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
    </>
  );
}

