import React, { useEffect, useRef, useState } from 'react';
import {
  Send,
  ShoppingBag,
  Sparkles,
  Wrench,
  CheckCircle2,
  AlertTriangle,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  User,
  LogOut,
  Plus,
  Minus,
  Trash2,
  Clock,
  MapPin,
  Copy,
  Check,
  RotateCcw,
  PackageCheck,
} from 'lucide-react';

interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
  allergens: string[];
  budget: number;
}

interface CartItem {
  dish_id: string;
  dish_name: string;
  restaurant_id: string;
  restaurant_name: string;
  veg_type: string;
  spice_level: number;
  quantity: number;
  unit_price: number;
  line_total: number;
}

interface CartView {
  restaurant_id: string | null;
  restaurant_name: string | null;
  items: CartItem[];
  subtotal: number;
  total: number;
  item_count: number;
  estimated_eta_minutes: number | null;
}

interface OrderView {
  id: string;
  restaurant_name: string;
  items: CartItem[];
  total_amount: number;
  delivery_address: string;
  eta_minutes: number;
  status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  created_at: string;
}

interface ToolTrace {
  name: string;
  args: Record<string, unknown>;
  ok?: boolean;
  summary?: string;
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  toolCalls?: ToolTrace[];
}

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
const COMMON_ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish'];
const ORDER_STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;

function renderFormattedText(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, i) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={i} className="font-semibold text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={i}>{part}</React.Fragment>;
  });
}

export default function App() {
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('twiggy_token'));
  const [user, setUser] = useState<UserProfile | null>(null);
  const [cart, setCart] = useState<CartView | null>(null);
  const [orders, setOrders] = useState<OrderView[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: 'welcome',
      role: 'assistant',
      content:
        'Namaste! I am **Genie**, your Twiggy AI food assistant. Tell me what you are craving (in English or Hinglish!), and I will safely filter by your diet & allergens, preview your cart, and confirm before placing any order.',
    },
  ]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceOutput, setVoiceOutput] = useState(false);

  // Auth form state
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [authEmail, setAuthEmail] = useState('demo@twiggy.in');
  const [authPassword, setAuthPassword] = useState('twiggy123');
  const [authName, setAuthName] = useState('');
  const [authCity, setAuthCity] = useState('Bengaluru');
  const [authDiet, setAuthDiet] = useState<'veg' | 'jain' | 'eggetarian' | 'nonveg'>('veg');
  const [authError, setAuthError] = useState('');

  // Profile edit state
  const [editCity, setEditCity] = useState('Bengaluru');
  const [editAddress, setEditAddress] = useState('');
  const [editDiet, setEditDiet] = useState<'veg' | 'jain' | 'eggetarian' | 'nonveg'>('veg');
  const [editAllergens, setEditAllergens] = useState<string[]>([]);
  const [editBudget, setEditBudget] = useState(500);

  const chatEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  useEffect(() => {
    if (!token) return;
    fetchMeAndData(token);
  }, [token]);

  // G3: Live Order SSE Stream
  useEffect(() => {
    if (!token) return;
    const es = new EventSource(`/api/orders/events/stream?token=${encodeURIComponent(token)}`);
    es.addEventListener('order_update', (ev) => {
      try {
        const updated: OrderView = JSON.parse((ev as MessageEvent).data);
        setOrders((prev) => {
          const existing = prev.find((o) => o.id === updated.id);
          if (existing && existing.status !== updated.status) {
            setMessages((msgs) => [
              ...msgs,
              {
                id: `ord_${updated.id}_${updated.status}`,
                role: 'assistant',
                content: `📦 **Order ${updated.id}** (${updated.restaurant_name}) is now **${updated.status}**${
                  updated.status === 'OUT_FOR_DELIVERY' ? ` (ETA ~${updated.eta_minutes} mins)` : ''
                }.`,
              },
            ]);
          }
          if (existing) return prev.map((o) => (o.id === updated.id ? updated : o));
          return [updated, ...prev];
        });
      } catch {
        // ignore
      }
    });
    return () => es.close();
  }, [token]);

  async function fetchMeAndData(authToken: string) {
    try {
      const headers = { Authorization: `Bearer ${authToken}` };
      const [meRes, cartRes, ordRes] = await Promise.all([
        fetch('/api/auth/me', { headers }),
        fetch('/api/cart', { headers }),
        fetch('/api/orders', { headers }),
      ]);
      if (!meRes.ok) {
        handleLogout();
        return;
      }
      const meData = await meRes.json();
      setUser(meData.user);
      setEditCity(meData.user.city);
      setEditAddress(meData.user.address);
      setEditDiet(meData.user.diet);
      setEditAllergens(meData.user.allergens || []);
      setEditBudget(meData.user.budget || 500);

      if (cartRes.ok) setCart(await cartRes.json());
      if (ordRes.ok) {
        const oData = await ordRes.json();
        setOrders(oData.orders || []);
      }
    } catch {
      // ignore
    }
  }

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError('');
    const endpoint = authMode === 'login' ? '/api/auth/login' : '/api/auth/signup';
    const body =
      authMode === 'login'
        ? { email: authEmail, password: authPassword }
        : { email: authEmail, password: authPassword, name: authName, city: authCity, diet: authDiet };

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const raw = await res.text();
      let data: any = {};
      try {
        data = raw ? JSON.parse(raw) : {};
      } catch {
        data = { message: `Server returned HTTP ${res.status} (non-JSON)` };
      }
      if (!res.ok) {
        setAuthError(data.message || `Authentication failed (HTTP ${res.status})`);
        return;
      }
      localStorage.setItem('twiggy_token', data.token);
      setToken(data.token);
      setUser(data.user);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Network error connecting to server');
    }
  }

  function handleLogout() {
    localStorage.removeItem('twiggy_token');
    setToken(null);
    setUser(null);
    setCart(null);
    setOrders([]);
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!token) return;
    const res = await fetch('/api/auth/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        city: editCity,
        address: editAddress,
        diet: editDiet,
        allergens: editAllergens,
        budget: Number(editBudget),
      }),
    });
    if (res.ok) {
      const data = await res.json();
      setUser(data.user);
      setShowProfileModal(false);
    }
  }

  async function sendMessage(textToSend?: string) {
    const content = (textToSend ?? input).trim();
    if (!content || !token || streaming) return;
    if (!textToSend) setInput('');

    const userMsg: ChatMessage = { id: `u_${Date.now()}`, role: 'user', content };
    const assistantId = `a_${Date.now()}`;
    setMessages((prev) => [
      ...prev,
      userMsg,
      { id: assistantId, role: 'assistant', content: '', toolCalls: [] },
    ]);
    setStreaming(true);

    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ message: content, sessionId: user?.id }),
      });

      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalReply = '';

      while (reader) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop() || '';

        for (const block of blocks) {
          const lines = block.split('\n');
          const eventLine = lines.find((l) => l.startsWith('event: '));
          const dataLine = lines.find((l) => l.startsWith('data: '));
          if (!eventLine || !dataLine) continue;
          const evType = eventLine.slice(7).trim();
          const payload = JSON.parse(dataLine.slice(6));

          if (evType === 'tool_call') {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, toolCalls: [...(m.toolCalls || []), { name: payload.name, args: payload.args }] }
                  : m
              )
            );
          } else if (evType === 'tool_result') {
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== assistantId) return m;
                const calls = [...(m.toolCalls || [])];
                let idx = -1;
                for (let j = calls.length - 1; j >= 0; j--) {
                  if (calls[j].name === payload.name && calls[j].ok === undefined) {
                    idx = j;
                    break;
                  }
                }
                if (idx >= 0) calls[idx] = { ...calls[idx], ok: payload.ok, summary: payload.summary };
                return { ...m, toolCalls: calls };
              })
            );
          } else if (evType === 'token') {
            finalReply += payload.text;
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, content: finalReply } : m))
            );
          } else if (evType === 'cart') {
            setCart(payload.cart);
          } else if (evType === 'done') {
            finalReply = payload.reply;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, content: payload.reply, toolCalls: payload.toolCalls }
                  : m
              )
            );
            if (payload.cart) setCart(payload.cart);
            if (payload.lastOrderId) {
              fetchMeAndData(token);
            }
            if (voiceOutput && 'speechSynthesis' in window) {
              const utter = new SpeechSynthesisUtterance(payload.reply.replace(/\*\*/g, ''));
              window.speechSynthesis.speak(utter);
            }
          }
        }
      }
    } catch {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId ? { ...m, content: 'Sorry, something went wrong connecting to Genie.' } : m
        )
      );
    } finally {
      setStreaming(false);
    }
  }

  async function updateQty(dishId: string, qty: number) {
    if (!token) return;
    const res = await fetch(`/api/cart/items/${dishId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ quantity: qty }),
    });
    if (res.ok) setCart(await res.json());
  }

  async function clearUserCart() {
    if (!token) return;
    const res = await fetch('/api/cart', {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) setCart(await res.json());
  }

  async function cancelActiveOrder(orderId: string) {
    if (!token) return;
    const res = await fetch(`/api/orders/${orderId}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      const updated = await res.json();
      setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
    }
  }

  function startVoiceInput() {
    const SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SR) {
      alert('Voice recognition is not supported in this browser.');
      return;
    }
    const recognition = new SR();
    recognition.lang = 'en-IN';
    recognition.interimResults = false;
    setListening(true);
    recognition.onresult = (event: any) => {
      const transcript = event.results[0][0].transcript;
      setListening(false);
      sendMessage(transcript);
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    recognition.start();
  }

  function copyMcpToken() {
    if (!token) return;
    navigator.clipboard.writeText(token);
    setCopiedToken(true);
    setTimeout(() => setCopiedToken(false), 2000);
  }

  if (!token || !user) {
    return (
      <div className="min-h-screen bg-stone-950 flex items-center justify-center p-4">
        <div className="w-full max-w-md bg-stone-900 border border-stone-800 rounded-2xl p-7 shadow-2xl">
          <div className="flex items-center gap-3 mb-6">
            <div className="w-11 h-11 rounded-xl bg-gradient-to-br from-orange-500 to-amber-500 flex items-center justify-center text-stone-950 font-bold text-xl">
              T
            </div>
            <div>
              <h1 className="text-xl font-bold text-white">Twiggy Genie</h1>
              <p className="text-xs text-stone-400">AI-Native Food Delivery &amp; MCP Platform</p>
            </div>
          </div>

          <div className="flex gap-2 mb-5 bg-stone-950 p-1 rounded-lg">
            <button
              onClick={() => setAuthMode('login')}
              className={`flex-1 py-2 text-sm font-medium rounded-md transition ${
                authMode === 'login' ? 'bg-orange-500 text-stone-950' : 'text-stone-400 hover:text-white'
              }`}
            >
              Log In
            </button>
            <button
              onClick={() => setAuthMode('signup')}
              className={`flex-1 py-2 text-sm font-medium rounded-md transition ${
                authMode === 'signup' ? 'bg-orange-500 text-stone-950' : 'text-stone-400 hover:text-white'
              }`}
            >
              Sign Up
            </button>
          </div>

          <form onSubmit={handleAuthSubmit} className="space-y-4">
            {authMode === 'signup' && (
              <div>
                <label className="block text-xs text-stone-400 mb-1">Full Name</label>
                <input
                  required
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                  placeholder="Priya Nair"
                  className="w-full bg-stone-950 border border-stone-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-orange-500"
                />
              </div>
            )}
            <div>
              <label className="block text-xs text-stone-400 mb-1">Email</label>
              <input
                type="email"
                required
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                className="w-full bg-stone-950 border border-stone-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-orange-500"
              />
            </div>
            <div>
              <label className="block text-xs text-stone-400 mb-1">Password</label>
              <input
                type="password"
                required
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                className="w-full bg-stone-950 border border-stone-800 rounded-lg px-3 py-2 text-sm text-white focus:outline-none focus:border-orange-500"
              />
            </div>
            {authMode === 'signup' && (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-stone-400 mb-1">City</label>
                  <select
                    value={authCity}
                    onChange={(e) => setAuthCity(e.target.value)}
                    className="w-full bg-stone-950 border border-stone-800 rounded-lg px-3 py-2 text-sm text-white"
                  >
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-stone-400 mb-1">Diet</label>
                  <select
                    value={authDiet}
                    onChange={(e) => setAuthDiet(e.target.value as any)}
                    className="w-full bg-stone-950 border border-stone-800 rounded-lg px-3 py-2 text-sm text-white"
                  >
                    {DIETS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
            {authError && <p className="text-xs text-red-400">{authError}</p>}
            <button
              type="submit"
              className="w-full bg-orange-500 hover:bg-orange-400 text-stone-950 font-semibold py-2.5 rounded-lg transition"
            >
              {authMode === 'login' ? 'Log In as Demo / User' : 'Create Account'}
            </button>
          </form>
          <p className="text-[11px] text-stone-500 mt-4 text-center">
            Demo account pre-filled: demo@twiggy.in / twiggy123
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-screen bg-stone-950 text-stone-100 flex flex-col overflow-hidden">
      {/* Top Navbar */}
      <header className="h-14 border-b border-stone-800/80 bg-stone-900/70 backdrop-blur px-4 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-orange-500 to-amber-500 flex items-center justify-center text-stone-950 font-bold">
            T
          </div>
          <div>
            <span className="font-bold text-white tracking-tight">Twiggy Genie</span>
            <span className="ml-2 text-[11px] px-2 py-0.5 rounded-full bg-orange-500/15 text-orange-400 border border-orange-500/30">
              MCP Connected
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <div className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-stone-800/70 border border-stone-700/60">
            <MapPin className="w-3.5 h-3.5 text-orange-400" />
            <span>{user.city}</span>
            <span className="text-stone-600">•</span>
            <span className="uppercase font-medium text-emerald-400">{user.diet}</span>
            {user.allergens.length > 0 && (
              <>
                <span className="text-stone-600">•</span>
                <span className="text-amber-400">No {user.allergens.join(', ')}</span>
              </>
            )}
          </div>

          <button
            onClick={copyMcpToken}
            title="Copy MCP Bearer Token"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-300 transition"
          >
            {copiedToken ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{copiedToken ? 'Copied' : 'MCP Token'}</span>
          </button>

          <button
            onClick={() => setShowProfileModal(true)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-200 transition"
          >
            <User className="w-3.5 h-3.5 text-orange-400" />
            <span className="hidden sm:inline">{user.name.split(' ')[0]}</span>
          </button>

          <button
            onClick={handleLogout}
            title="Log out"
            className="p-1.5 rounded-lg bg-stone-800 hover:bg-stone-700 text-stone-400 hover:text-white transition"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Main Split Layout */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left: Streaming Genie Chat */}
        <main className="flex-1 flex flex-col min-w-0">
          <div className="flex-1 overflow-y-auto p-4 md:p-6 space-y-5">
            {messages.map((m) => (
              <div
                key={m.id}
                className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-2xl rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                    m.role === 'user'
                      ? 'bg-orange-500 text-stone-950 font-medium rounded-br-sm'
                      : 'bg-stone-900 border border-stone-800 text-stone-200 rounded-bl-sm'
                  }`}
                >
                  {m.toolCalls && m.toolCalls.length > 0 && (
                    <div className="mb-3 space-y-1.5">
                      {m.toolCalls.map((tc, idx) => (
                        <div
                          key={idx}
                          className="flex items-center gap-2 text-[11px] px-2.5 py-1.5 rounded-lg bg-stone-950/80 border border-stone-800 text-stone-300"
                        >
                          <Wrench className="w-3 h-3 text-orange-400 shrink-0" />
                          <span className="font-mono text-orange-300">{tc.name}</span>
                          <span className="text-stone-500 truncate">
                            {Object.keys(tc.args).length > 0 ? JSON.stringify(tc.args) : '{}'}
                          </span>
                          <span className="ml-auto flex items-center gap-1 shrink-0">
                            {tc.ok === undefined ? (
                              <span className="text-stone-400">running...</span>
                            ) : tc.ok ? (
                              <>
                                <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                                <span className="text-emerald-300">{tc.summary}</span>
                              </>
                            ) : (
                              <>
                                <AlertTriangle className="w-3 h-3 text-red-400" />
                                <span className="text-red-300">{tc.summary}</span>
                              </>
                            )}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="whitespace-pre-wrap">
                    {m.content ? renderFormattedText(m.content) : streaming ? 'Thinking...' : ''}
                  </div>
                </div>
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>

          {/* Quick Prompt Chips */}
          <div className="px-4 pb-2 flex gap-2 overflow-x-auto shrink-0">
            {[
              'Order something spicy under 300 in 30 minutes',
              'Make it two',
              'Swap for something less spicy',
              'Yes, confirm order',
              'Track my order',
            ].map((chip) => (
              <button
                key={chip}
                onClick={() => sendMessage(chip)}
                disabled={streaming}
                className="text-xs px-3 py-1.5 rounded-full bg-stone-900 hover:bg-stone-800 border border-stone-800 text-stone-300 whitespace-nowrap transition"
              >
                <Sparkles className="w-3 h-3 inline mr-1.5 text-orange-400" />
                {chip}
              </button>
            ))}
          </div>

          {/* Chat Input */}
          <div className="p-4 border-t border-stone-800/80 bg-stone-900/40 shrink-0">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                sendMessage();
              }}
              className="flex items-center gap-2 max-w-4xl mx-auto"
            >
              <button
                type="button"
                onClick={startVoiceInput}
                title="Voice Ordering"
                className={`p-2.5 rounded-xl border transition ${
                  listening
                    ? 'bg-red-500/20 border-red-500 text-red-400 animate-pulse'
                    : 'bg-stone-900 border-stone-800 text-stone-400 hover:text-white'
                }`}
              >
                {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
              <button
                type="button"
                onClick={() => setVoiceOutput((v) => !v)}
                title="Toggle Spoken Replies"
                className={`p-2.5 rounded-xl border transition ${
                  voiceOutput
                    ? 'bg-orange-500/20 border-orange-500 text-orange-400'
                    : 'bg-stone-900 border-stone-800 text-stone-400 hover:text-white'
                }`}
              >
                {voiceOutput ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
              </button>
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Ask Genie in English or Hinglish... (e.g. 'spicy veg under 300 in 30 mins')"
                className="flex-1 bg-stone-900 border border-stone-800 rounded-xl px-4 py-2.5 text-sm text-white placeholder-stone-500 focus:outline-none focus:border-orange-500"
              />
              <button
                type="button"
                title="Reset Chat Session"
                onClick={async () => {
                  await fetch('/api/chat/reset', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                    body: JSON.stringify({ sessionId: user.id }),
                  });
                  setMessages([messages[0]]);
                }}
                className="p-2.5 rounded-xl bg-stone-900 border border-stone-800 text-stone-400 hover:text-white transition"
              >
                <RotateCcw className="w-4 h-4" />
              </button>
              <button
                type="submit"
                disabled={streaming || !input.trim()}
                className="px-4 py-2.5 rounded-xl bg-orange-500 hover:bg-orange-400 disabled:opacity-40 text-stone-950 font-semibold text-sm flex items-center gap-1.5 transition"
              >
                <Send className="w-4 h-4" />
                <span>Send</span>
              </button>
            </form>
          </div>
        </main>

        {/* Right: Live Cart & Live Order Tracking */}
        <aside className="w-80 lg:w-96 border-l border-stone-800/80 bg-stone-900/30 flex flex-col overflow-y-auto p-4 space-y-5 shrink-0">
          {/* Live Cart Panel */}
          <section className="bg-stone-900 border border-stone-800 rounded-2xl p-4">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <ShoppingBag className="w-4 h-4 text-orange-400" />
                <h2 className="font-semibold text-sm text-white">Live Cart</h2>
              </div>
              {cart && cart.items.length > 0 && (
                <button
                  onClick={clearUserCart}
                  className="text-xs text-stone-400 hover:text-red-400 flex items-center gap-1"
                >
                  <Trash2 className="w-3 h-3" />
                  Clear
                </button>
              )}
            </div>

            {!cart || cart.items.length === 0 ? (
              <p className="text-xs text-stone-500 py-6 text-center">
                Your cart is empty. Ask Genie to find something delicious!
              </p>
            ) : (
              <div className="space-y-3">
                <div className="text-xs text-orange-300 font-medium flex items-center justify-between">
                  <span>{cart.restaurant_name}</span>
                  {cart.estimated_eta_minutes && (
                    <span className="flex items-center gap-1 text-stone-400">
                      <Clock className="w-3 h-3" />
                      {cart.estimated_eta_minutes}m
                    </span>
                  )}
                </div>
                <div className="divide-y divide-stone-800">
                  {cart.items.map((item) => (
                    <div key={item.dish_id} className="py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-white truncate">{item.dish_name}</p>
                        <p className="text-[11px] text-stone-400">₹{item.unit_price} each</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => updateQty(item.dish_id, item.quantity - 1)}
                          className="w-6 h-6 rounded-md bg-stone-800 hover:bg-stone-700 flex items-center justify-center"
                        >
                          <Minus className="w-3 h-3" />
                        </button>
                        <span className="text-xs font-mono w-4 text-center">{item.quantity}</span>
                        <button
                          onClick={() => updateQty(item.dish_id, item.quantity + 1)}
                          className="w-6 h-6 rounded-md bg-stone-800 hover:bg-stone-700 flex items-center justify-center"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                        <span className="text-xs font-semibold text-white w-12 text-right">
                          ₹{item.line_total}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="pt-2 border-t border-stone-800 flex items-center justify-between text-sm font-bold text-white">
                  <span>Total</span>
                  <span>₹{cart.total}</span>
                </div>
                <button
                  onClick={() => sendMessage('yes, confirm order')}
                  disabled={streaming}
                  className="w-full py-2 rounded-xl bg-orange-500 hover:bg-orange-400 text-stone-950 font-semibold text-xs transition"
                >
                  Confirm &amp; Place Order
                </button>
              </div>
            )}
          </section>

          {/* G3: Live Order Tracker */}
          <section className="bg-stone-900 border border-stone-800 rounded-2xl p-4">
            <div className="flex items-center gap-2 mb-3">
              <PackageCheck className="w-4 h-4 text-emerald-400" />
              <h2 className="font-semibold text-sm text-white">Live Orders</h2>
            </div>

            {orders.length === 0 ? (
              <p className="text-xs text-stone-500 py-4 text-center">No orders yet.</p>
            ) : (
              <div className="space-y-3">
                {orders.slice(0, 3).map((ord) => {
                  const stepIdx = ORDER_STEPS.indexOf(ord.status as any);
                  return (
                    <div key={ord.id} className="p-3 rounded-xl bg-stone-950/70 border border-stone-800 space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-mono text-stone-300">{ord.id}</span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                            ord.status === 'DELIVERED'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : ord.status === 'CANCELLED'
                              ? 'bg-red-500/20 text-red-300'
                              : 'bg-orange-500/20 text-orange-300'
                          }`}
                        >
                          {ord.status}
                        </span>
                      </div>
                      <p className="text-xs font-medium text-white">
                        {ord.restaurant_name} • ₹{ord.total_amount}
                      </p>
                      {ord.status !== 'CANCELLED' && (
                        <div className="grid grid-cols-5 gap-1 pt-1">
                          {ORDER_STEPS.map((s, i) => (
                            <div
                              key={s}
                              title={s}
                              className={`h-1.5 rounded-full transition-all ${
                                i <= stepIdx ? 'bg-emerald-400' : 'bg-stone-800'
                              }`}
                            />
                          ))}
                        </div>
                      )}
                      {ord.status !== 'DELIVERED' && ord.status !== 'CANCELLED' && (
                        <button
                          onClick={() => cancelActiveOrder(ord.id)}
                          className="text-[11px] text-red-400 hover:underline"
                        >
                          Cancel Order
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </aside>
      </div>

      {/* Profile Modal */}
      {showProfileModal && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center p-4 z-50">
          <form
            onSubmit={handleSaveProfile}
            className="w-full max-w-md bg-stone-900 border border-stone-800 rounded-2xl p-6 space-y-4"
          >
            <h3 className="text-lg font-bold text-white">Dietary &amp; Delivery Profile</h3>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-stone-400 mb-1">City</label>
                <select
                  value={editCity}
                  onChange={(e) => setEditCity(e.target.value)}
                  className="w-full bg-stone-950 border border-stone-800 rounded-lg px-3 py-2 text-sm text-white"
                >
                  {CITIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-stone-400 mb-1">Diet</label>
                <select
                  value={editDiet}
                  onChange={(e) => setEditDiet(e.target.value as any)}
                  className="w-full bg-stone-950 border border-stone-800 rounded-lg px-3 py-2 text-sm text-white"
                >
                  {DIETS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs text-stone-400 mb-1">Delivery Address</label>
              <input
                value={editAddress}
                onChange={(e) => setEditAddress(e.target.value)}
                className="w-full bg-stone-950 border border-stone-800 rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-stone-400 mb-1">Default Budget (₹)</label>
              <input
                type="number"
                value={editBudget}
                onChange={(e) => setEditBudget(Number(e.target.value))}
                className="w-full bg-stone-950 border border-stone-800 rounded-lg px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="block text-xs text-stone-400 mb-1.5">Allergens (strictly blocked)</label>
              <div className="flex flex-wrap gap-2">
                {COMMON_ALLERGENS.map((a) => {
                  const active = editAllergens.includes(a);
                  return (
                    <button
                      type="button"
                      key={a}
                      onClick={() =>
                        setEditAllergens((prev) =>
                          active ? prev.filter((x) => x !== a) : [...prev, a]
                        )
                      }
                      className={`px-2.5 py-1 rounded-full text-xs border transition ${
                        active
                          ? 'bg-red-500/20 border-red-500 text-red-300'
                          : 'bg-stone-950 border-stone-800 text-stone-400'
                      }`}
                    >
                      {a}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowProfileModal(false)}
                className="px-4 py-2 rounded-lg bg-stone-800 text-sm text-stone-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-orange-500 text-stone-950 font-semibold text-sm"
              >
                Save Profile
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
