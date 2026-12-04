package it.fede.jeppviewer;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Piano di volo SimBrief, tracker live e logbook — con lo stesso stile dell'app.
 */
public class CloudActivity extends Activity {

    private static final int INK = Color.parseColor("#0a0e17");
    private static final int CARD = Color.parseColor("#1a2334");
    private static final int CARD_LIT = Color.parseColor("#212c44");
    private static final int STROKE = Color.parseColor("#2a3a57");
    private static final int TEXT = Color.parseColor("#e6edf7");
    private static final int DIM = Color.parseColor("#93a4c3");
    private static final int ACCENT = Color.parseColor("#38bdf8");
    private static final int ACCENT2 = Color.parseColor("#7c7cf3");
    private static final int GREEN = Color.parseColor("#34d399");

    private final Handler ui = new Handler(Looper.getMainLooper());
    private LinearLayout body;
    private LinearLayout tabRow;
    private String tab = "piano";

    private JSONObject plan;
    private JSONObject live;
    private JSONArray logbook;
    private String liveId;
    private ImageView photoView;
    private String photoReg;

    private TextView lvAlt, lvGs, lvHdg, lvDist;
    private TextView status;
    private String pendingEmail;
    private boolean showCode;

    private boolean destroyed;

    /* ------------------------------- lifecycle ------------------------------ */

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        buildShell();
        selectTab("piano");
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        ui.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    /* -------------------------------- layout -------------------------------- */

    private int dp(float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()));
    }

    private GradientDrawable bg(int color, float radius) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(radius));
        g.setStroke(dp(1), STROKE);
        return g;
    }

    private void buildShell() {
        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(INK);
        sv.setFillViewport(true);

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(dp(16), dp(18), dp(16), dp(28));
        col.setBackgroundColor(INK);
        sv.addView(col, new ScrollView.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        LinearLayout head = new LinearLayout(this);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);

        TextView back = new TextView(this);
        back.setText("‹");
        back.setTextColor(ACCENT);
        back.setTextSize(TypedValue.COMPLEX_UNIT_SP, 30);
        back.setGravity(Gravity.CENTER);
        back.setPadding(dp(6), 0, dp(14), dp(4));
        back.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                finish();
            }
        });
        head.addView(back);

        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        TextView t1 = new TextView(this);
        t1.setText("Piano di volo");
        t1.setTextColor(TEXT);
        t1.setTextSize(TypedValue.COMPLEX_UNIT_SP, 21);
        t1.setTypeface(Typeface.DEFAULT_BOLD);
        TextView t2 = new TextView(this);
        t2.setText("SimBrief · tracker live · logbook");
        t2.setTextColor(DIM);
        t2.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        titles.addView(t1);
        titles.addView(t2);
        head.addView(titles);
        col.addView(head);

        // le due schermate dell'app: "Chart" e "Piano & Tracker"
        LinearLayout screens = new LinearLayout(this);
        screens.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams spl = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        spl.topMargin = dp(14);
        col.addView(screens, spl);

        TextView cChart = chip("🗺  Chart", false, ACCENT2);
        TextView cFlight = chip("✈  Piano & Tracker", true, INK);
        LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        clp.rightMargin = dp(8);
        screens.addView(cChart, clp);
        screens.addView(cFlight, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        cChart.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                finish();
            }
        });

        // tab
        tabRow = new LinearLayout(this);
        tabRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        rp.topMargin = dp(10);
        col.addView(tabRow, rp);

        body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams bp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        bp.topMargin = dp(8);
        col.addView(body, bp);

        status = new TextView(this);
        status.setTextColor(GREEN);
        status.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        status.setPadding(dp(2), dp(10), dp(2), 0);
        col.addView(status);

        setContentView(sv);
    }

    /** Chip arrotondata con lo stile dell'app (bg_chip): usata come scheda. */
    private TextView chip(String text, boolean selected, int color) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setTextColor(color);
        t.setGravity(Gravity.CENTER);
        t.setPadding(dp(8), dp(10), dp(8), dp(10));
        int bgId = getResources().getIdentifier("bg_chip", "drawable", getPackageName());
        if (bgId != 0) t.setBackgroundResource(bgId);
        else t.setBackground(bg(CARD, 999));
        t.setSelected(selected);
        return t;
    }

    private void selectTab(String t) {
        tab = t;
        if (liveId != null && !"live".equals(t)) liveId = null;
        buildTabs();
        render();
    }

    private void buildTabs() {
        tabRow.removeAllViews();
        String[][] tabs = {{"piano", "Piano"}, {"live", "Live"}, {"log", "Logbook"}, {"acc", "Account"}};
        for (final String[] t : tabs) {
            final boolean on = t[0].equals(tab);
            TextView c = new TextView(this);
            c.setText(t[1]);
            c.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            c.setTypeface(Typeface.DEFAULT_BOLD);
            c.setGravity(Gravity.CENTER);
            c.setPadding(dp(6), dp(10), dp(6), dp(10));
            c.setTextColor(on ? Color.parseColor("#04222b") : DIM);
            c.setBackground(bg(on ? ACCENT : CARD, 12));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
            lp.rightMargin = dp(6);
            c.setLayoutParams(lp);
            c.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    selectTab(t[0]);
                }
            });
            tabRow.addView(c);
        }
    }

    private void render() {
        body.removeAllViews();
        setStatus("");
        if ("live".equals(tab)) renderLive();
        else if ("log".equals(tab)) renderLogbook();
        else if ("acc".equals(tab)) renderAccount();
        else renderPiano();
    }

    /* --------------------------------- widget -------------------------------- */

    private LinearLayout card() {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackground(bg(CARD, 18));
        c.setPadding(dp(14), dp(14), dp(14), dp(14));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.bottomMargin = dp(12);
        c.setLayoutParams(lp);
        return c;
    }

    private TextView section(String s) {
        TextView t = new TextView(this);
        t.setText(s.toUpperCase());
        t.setTextColor(ACCENT);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setPadding(0, 0, 0, dp(8));
        return t;
    }

    private TextView label(String s) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextColor(DIM);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        t.setPadding(0, dp(8), 0, dp(4));
        return t;
    }

    private TextView value(String s, int size, int color) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextColor(color);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, size);
        return t;
    }

    private EditText input(String hint, String val, boolean password) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setText(val == null ? "" : val);
        e.setTextColor(TEXT);
        e.setHintTextColor(Color.parseColor("#5b6b8c"));
        e.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        e.setSingleLine(true);
        e.setBackground(bg(Color.parseColor("#121927"), 14));
        e.setPadding(dp(12), dp(10), dp(12), dp(10));
        if (password) e.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        return e;
    }

    private TextView button(String text, boolean primary) {
        TextView b = new TextView(this);
        b.setText(text);
        b.setGravity(Gravity.CENTER);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        b.setTextColor(primary ? Color.parseColor("#04222b") : TEXT);
        b.setBackground(bg(primary ? ACCENT : CARD_LIT, 14));
        b.setPadding(dp(12), dp(12), dp(12), dp(12));
        return b;
    }

    private void add(View v, LinearLayout parent, int topMargin) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(topMargin);
        parent.addView(v, lp);
    }

    private void setStatus(String s) {
        if (status == null) return;
        status.setText(s == null ? "" : s);
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_LONG).show();
    }

    private void backThread(final Runnable r) {
        new Thread(r).start();
    }

    /* ---------------------------------- piano -------------------------------- */

    private void renderPiano() {
        LinearLayout c = card();
        c.addView(section("Piano di volo SimBrief"));

        if (!Cloud.signedIn(this)) {
            c.addView(value("Accedi nella scheda Account: il piano e le chart arrivano dal tuo profilo.", 13, DIM));
            body.addView(c);
            return;
        }

        String saved = Cloud.prefs(this).getString("sb_user", "");
        final EditText sb = input("Username SimBrief (es. federico)", saved, false);
        c.addView(label("Username SimBrief"));
        c.addView(sb);

        TextView go = button("Carica piano e chart", true);
        add(go, c, 12);
        go.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String user = sb.getText().toString().trim();
                if (user.isEmpty()) {
                    toast("Inserisci lo username SimBrief");
                    return;
                }
                Cloud.prefs(CloudActivity.this).edit().putString("sb_user", user).apply();
                loadPlan(user);
            }
        });
        body.addView(c);

        if (plan != null) body.addView(planCard(plan));
    }

    private void loadPlan(final String user) {
        setStatus("Carico il piano…");
        backThread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject req = new JSONObject();
                    req.put("simbrief", user);
                    final JSONObject r = Cloud.call(CloudActivity.this, "/api/plan", req);
                    final JSONObject p = r.getJSONObject("plan");
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed) return;
                            plan = p;
                            setStatus("");
                            render();
                            if (p.optString("reg", "").length() > 0 && photoView == null) loadPhoto(p.optString("reg"), null);
                        }
                    });
                } catch (final Exception e) {
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            setStatus("");
                            toast("SimBrief: " + e.getMessage());
                        }
                    });
                }
            }
        });
    }

    private LinearLayout planCard(JSONObject p) {
        LinearLayout c = card();
        LinearLayout head = new LinearLayout(this);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);
        head.addView(badge(p.optString("origin", "????"), ACCENT2));
        TextView arrow = value("  →  ", 18, DIM);
        head.addView(arrow);
        head.addView(badge(p.optString("dest", "????"), Color.parseColor("#ec4899")));
        TextView cs = value("  " + p.optString("callsign", ""), 13, DIM);
        head.addView(cs);
        c.addView(head);

        String line = p.optString("originName", "") + " → " + p.optString("destName", "");
        add(value(line, 12, DIM), c, 8);

        LinearLayout grid = new LinearLayout(this);
        grid.setOrientation(LinearLayout.HORIZONTAL);
        grid.addView(stat("Distanza", p.optString("distanceNm", "—"), "NM"), 0);
        grid.addView(stat("Quota", p.optString("cruiseAlt", "—"), "ft"), 1);
        grid.addView(stat("Pista EP", p.optString("depRwy", "—"), ""), 2);
        grid.addView(stat("Pista AR", p.optString("arrRwy", "—"), ""), 3);
        add(grid, c, 12);

        if (p.optString("reg").length() > 0 || p.optString("aircraftType").length() > 0) {
            add(value(p.optString("aircraftType") + "  " + p.optString("reg"), 13, TEXT), c, 10);
        }
        if (photoView == null && p.optString("reg").length() > 0) {
            ImageView iv = new ImageView(this);
            photoView = iv;
            add(iv, c, 10);
            loadPhoto(p.optString("reg"), iv);
        }

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        TextView ep = button("Chart " + p.optString("origin"), false);
        TextView ar = button("Chart " + p.optString("dest"), false);
        LinearLayout.LayoutParams lp1 = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        lp1.rightMargin = dp(8);
        row.addView(ep, lp1);
        row.addView(ar, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        add(row, c, 12);
        ep.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openCharts(plan.optString("origin"));
            }
        });
        ar.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openCharts(plan.optString("dest"));
            }
        });

        if (p.optString("route").length() > 0) {
            add(value(p.optString("route"), 12, DIM), c, 12);
        }
        return c;
    }

    private TextView badge(String text, int color) {
        TextView t = new TextView(this);
        t.setText(text);
        t.setTextColor(Color.WHITE);
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        t.setTypeface(Typeface.DEFAULT_BOLD);
        GradientDrawable g = new GradientDrawable();
        g.setColor(color);
        g.setCornerRadius(dp(11));
        t.setBackground(g);
        t.setPadding(dp(12), dp(9), dp(12), dp(9));
        return t;
    }

    private LinearLayout stat(String k, String v, String unit) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setBackground(bg(Color.parseColor("#121927"), 12));
        box.setPadding(dp(10), dp(9), dp(10), dp(9));
        TextView kk = value(k.toUpperCase(), 10, DIM);
        TextView vv = value(v + (unit.isEmpty() ? "" : " " + unit), 15, TEXT);
        vv.setTypeface(Typeface.DEFAULT_BOLD);
        box.addView(kk);
        box.addView(vv);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        lp.rightMargin = dp(6);
        box.setLayoutParams(lp);
        return box;
    }

    private void openCharts(String icao) {
        if (icao == null || icao.trim().isEmpty()) {
            toast("ICAO mancante");
            return;
        }
        Intent i = new Intent();
        i.setClassName(this, "it.fede.jeppviewer.MainActivity");
        i.putExtra("search", icao.trim().toUpperCase());
        i.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP);
        startActivity(i);
    }

    /* ---------------------------------- live --------------------------------- */

    private void renderLive() {
        if (!Cloud.signedIn(this)) {
            LinearLayout c = card();
            c.addView(section("Tracker live"));
            c.addView(value("Accedi nella scheda Account per seguire il volo.", 13, DIM));
            body.addView(c);
            return;
        }
        if (live == null) {
            LinearLayout c = card();
            c.addView(section("Tracker live"));
            c.addView(value("Cerco il volo…", 13, DIM));
            body.addView(c);
            pollLive();
            return;
        }
        JSONObject f = live.optJSONObject("flight");
        if (f == null) {
            LinearLayout c = card();
            c.addView(section("Tracker live"));
            c.addView(value("Nessun volo attivo. Avvia tracker Fede.exe sul PC: posizione, chart e foto arrivano qui.", 13, DIM));
            TextView go = button("Aggiorna", false);
            add(go, c, 12);
            go.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    live = null;
                    render();
                }
            });
            body.addView(c);
            return;
        }

        LinearLayout c = card();
        LinearLayout head = new LinearLayout(this);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);
        head.addView(badge(f.optString("dep", "????"), ACCENT2));
        head.addView(value("  →  ", 18, DIM));
        head.addView(badge(f.optString("arr", "????"), Color.parseColor("#ec4899")));
        head.addView(value("  " + f.optString("callsign", ""), 13, DIM));
        c.addView(head);

        LinearLayout grid = new LinearLayout(this);
        grid.setOrientation(LinearLayout.HORIZONTAL);
        lvAlt = subStat("ALT", "ft");
        lvGs = subStat("GS", "kt");
        lvHdg = subStat("HDG", "°");
        lvDist = subStat("DIST", "NM");
        grid.addView((View) lvAlt.getParent());
        grid.addView((View) lvGs.getParent());
        grid.addView((View) lvHdg.getParent());
        grid.addView((View) lvDist.getParent());
        add(grid, c, 12);

        add(value(f.optString("reg") + "  " + f.optString("aircraft"), 13, TEXT), c, 10);

        if (photoView == null) {
            ImageView iv = new ImageView(this);
            photoView = iv;
            add(iv, c, 10);
        }
        if (photoReg == null && f.optString("reg").length() > 0) loadPhoto(f.optString("reg"), photoView);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        TextView ep = button("Chart " + f.optString("dep"), false);
        TextView ar = button("Chart " + f.optString("arr"), false);
        LinearLayout.LayoutParams lp1 = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        lp1.rightMargin = dp(8);
        row.addView(ep, lp1);
        row.addView(ar, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        add(row, c, 12);
        ep.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openCharts(((JSONObject) live.optJSONObject("flight")).optString("dep"));
            }
        });
        ar.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openCharts(((JSONObject) live.optJSONObject("flight")).optString("arr"));
            }
        });
        body.addView(c);

        updateLiveValues(f);
        pollLive();
    }

    private TextView subStat(String k, String unit) {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setBackground(bg(Color.parseColor("#121927"), 12));
        box.setPadding(dp(10), dp(9), dp(10), dp(9));
        TextView kk = value(k, 10, DIM);
        TextView vv = value("—", 16, ACCENT);
        vv.setTypeface(Typeface.DEFAULT_BOLD);
        box.addView(kk);
        box.addView(vv);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        lp.rightMargin = dp(6);
        box.setLayoutParams(lp);
        vv.setTag(unit);
        return vv;
    }

    private void updateLiveValues(JSONObject f) {
        if (lvAlt != null) lvAlt.setText(f.optString("alt", "0") + " ft");
        if (lvGs != null) lvGs.setText(f.optString("gs", "0") + " kt");
        if (lvHdg != null) lvHdg.setText(f.optString("hdg", "0") + "°");
        if (lvDist != null) lvDist.setText(Math.round(f.optDouble("distance", 0)) + " NM");
    }

    private void pollLive() {
        if (!"live".equals(tab)) return;
        ui.postDelayed(new Runnable() {
            @Override
            public void run() {
                if (destroyed || !"live".equals(tab)) return;
                backThread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            final JSONObject r = Cloud.call(CloudActivity.this, "/api/live", null);
                            ui.post(new Runnable() {
                                @Override
                                public void run() {
                                    if (destroyed || !"live".equals(tab)) return;
                                    JSONObject f = r.optJSONObject("flight");
                                    String id = f == null ? null : f.optString("id");
                                    boolean same = id != null && id.equals(liveId);
                                    live = r;
                                    liveId = id;
                                    if (same && lvAlt != null && f != null) {
                                        updateLiveValues(f);
                                    } else {
                                        photoView = null;
                                        photoReg = null;
                                        render();
                                    }
                                }
                            });
                            if (destroyed || !"live".equals(tab)) return;
                            pollLive();
                        } catch (Exception e) {
                            ui.post(new Runnable() {
                                @Override
                                public void run() {
                                    if (destroyed || !"live".equals(tab)) return;
                                    pollLive();
                                }
                            });
                        }
                    }
                });
            }
        }, 5000);
    }

    private void loadPhoto(final String reg, final ImageView into) {
        photoReg = reg;
        backThread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject r = Cloud.call(CloudActivity.this, "/api/photo?reg=" + reg, null);
                    final JSONObject ph = r.optJSONObject("photo");
                    if (ph == null) return;
                    String url = ph.optString("url");
                    if (url.isEmpty()) return;
                    Bitmap bmp = download(url);
                    if (bmp == null) return;
                    final Bitmap fb = bmp;
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            ImageView iv = into != null ? into : photoView;
                            if (iv == null || destroyed) return;
                            iv.setImageBitmap(fb);
                            iv.setAdjustViewBounds(true);
                            iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
                            iv.setBackground(bg(CARD_LIT, 14));
                        }
                    });
                } catch (Exception ignored) {
                }
            }
        });
    }

    private Bitmap download(String url) {
        HttpURLConnection con = null;
        try {
            con = (HttpURLConnection) new URL(url).openConnection();
            con.setConnectTimeout(15000);
            con.setReadTimeout(20000);
            con.setRequestProperty("User-Agent", "JeppViewer-Android/1.0");
            InputStream is = con.getInputStream();
            Bitmap b = BitmapFactory.decodeStream(is);
            is.close();
            return b;
        } catch (Exception e) {
            return null;
        } finally {
            if (con != null) con.disconnect();
        }
    }

    /* -------------------------------- logbook -------------------------------- */

    private void renderLogbook() {
        if (!Cloud.signedIn(this)) {
            LinearLayout c = card();
            c.addView(section("Logbook"));
            c.addView(value("Accedi nella scheda Account per vedere i tuoi voli.", 13, DIM));
            body.addView(c);
            return;
        }
        if (logbook == null) {
            LinearLayout c = card();
            c.addView(section("Logbook"));
            c.addView(value("Carico i voli…", 13, DIM));
            body.addView(c);
            loadLogbook();
            return;
        }
        LinearLayout c = card();
        c.addView(section("Logbook · " + logbook.length() + " voli"));
        if (logbook.length() == 0) {
            c.addView(value("Ancora nessun volo. Avvia il tracker e vola: i voli finiscono qui da soli.", 13, DIM));
        }
        for (int i = 0; i < logbook.length(); i++) {
            JSONObject f = logbook.optJSONObject(i);
            if (f == null) continue;
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.VERTICAL);
            row.setBackground(bg(Color.parseColor("#121927"), 12));
            row.setPadding(dp(12), dp(10), dp(12), dp(10));
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            lp.bottomMargin = dp(8);
            row.setLayoutParams(lp);

            TextView route = value(f.optString("dep", "????") + " → " + f.optString("arr", "????")
                    + "   " + f.optString("callsign", ""), 14, TEXT);
            route.setTypeface(Typeface.DEFAULT_BOLD);
            row.addView(route);
            long start = f.optLong("started_at", 0);
            long end = f.optLong("ended_at", 0);
            String sub = (end > start ? Cloud.dur(end - start) : "in corso")
                    + " · " + Math.round(f.optDouble("distance", 0)) + " NM · max "
                    + f.optString("max_alt", "0") + " ft";
            row.addView(value(sub, 11, DIM));
            c.addView(row);
        }
        body.addView(c);
    }

    private void loadLogbook() {
        backThread(new Runnable() {
            @Override
            public void run() {
                try {
                    final JSONObject r = Cloud.call(CloudActivity.this, "/api/flights", null);
                    final JSONArray arr = r.optJSONArray("flights");
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            if (destroyed) return;
                            logbook = arr == null ? new JSONArray() : arr;
                            render();
                        }
                    });
                } catch (final Exception e) {
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            toast("Logbook: " + e.getMessage());
                        }
                    });
                }
            }
        });
    }

    /* -------------------------------- account -------------------------------- */

    private void renderAccount() {
        LinearLayout c = card();
        c.addView(section("Account JeppViewer"));
        if (Cloud.signedIn(this)) {
            String email = Cloud.prefs(this).getString("cloud_email", "");
            c.addView(value(email, 15, TEXT));
            c.addView(value("Accesso permanente su questo dispositivo.", 12, DIM));
            TextView out = button("Esci dall'account", false);
            add(out, c, 12);
            out.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    backThread(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                Cloud.call(CloudActivity.this, "/api/logout", new JSONObject());
                            } catch (Exception ignored) {
                            }
                        }
                    });
                    Cloud.logout(CloudActivity.this);
                    plan = null;
                    live = null;
                    logbook = null;
                    render();
                }
            });
        } else if (showCode && pendingEmail != null) {
            c.addView(value("Codice inviato a " + pendingEmail, 13, TEXT));
            final EditText code = input("Codice a 6 cifre", "", false);
            code.setInputType(InputType.TYPE_CLASS_NUMBER);
            c.addView(label("Codice di verifica"));
            c.addView(code);
            TextView ok = button("Verifica e accedi", true);
            add(ok, c, 12);
            ok.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    verify(pendingEmail, code.getText().toString().trim());
                }
            });
            TextView back = button("← Indietro", false);
            add(back, c, 8);
            back.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    showCode = false;
                    render();
                }
            });
        } else {
            final EditText email = input("Email", Cloud.prefs(this).getString("cloud_email", ""), false);
            email.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
            final EditText pass = input("Password (min 6 caratteri)", "", true);
            c.addView(label("Email"));
            c.addView(email);
            c.addView(label("Password"));
            c.addView(pass);

            TextView in = button("Accedi", true);
            add(in, c, 14);
            in.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    login(email.getText().toString().trim(), pass.getText().toString());
                }
            });
            TextView reg = button("Crea account (codice via email)", false);
            add(reg, c, 8);
            reg.setOnClickListener(new View.OnClickListener() {
                @Override
                public void onClick(View v) {
                    register(email.getText().toString().trim(), pass.getText().toString());
                }
            });
        }
        body.addView(c);

        LinearLayout s = card();
        s.addView(section("Server"));
        final EditText srv = input("https://…", Cloud.server(this), false);
        s.addView(srv);
        TextView save = button("Salva server", false);
        add(save, s, 10);
        save.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                Cloud.setServer(CloudActivity.this, srv.getText().toString());
                toast("Server salvato");
                render();
            }
        });
        body.addView(s);
    }

    private void login(final String email, final String pass) {
        if (email.isEmpty() || pass.length() < 6) {
            toast("Inserisci email e password (min 6 caratteri)");
            return;
        }
        setStatus("Accesso…");
        backThread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject req = new JSONObject();
                    req.put("email", email);
                    req.put("password", pass);
                    final JSONObject r = Cloud.call(CloudActivity.this, "/api/login", req);
                    Cloud.setToken(CloudActivity.this, r.optString("token"));
                    Cloud.prefs(CloudActivity.this).edit().putString("cloud_email", email).apply();
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            setStatus("");
                            toast("Accesso eseguito");
                            plan = null;
                            live = null;
                            logbook = null;
                            selectTab("piano");
                        }
                    });
                } catch (final Exception e) {
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            setStatus("");
                            toast(e.getMessage());
                        }
                    });
                }
            }
        });
    }

    private void register(final String email, final String pass) {
        if (email.isEmpty() || pass.length() < 6) {
            toast("Inserisci email e password (min 6 caratteri)");
            return;
        }
        setStatus("Creo l'account…");
        backThread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject req = new JSONObject();
                    req.put("email", email);
                    req.put("password", pass);
                    final JSONObject r = Cloud.call(CloudActivity.this, "/api/register", req);
                    final String devCode = r.optString("code", "");
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            setStatus("");
                            pendingEmail = email;
                            showCode = true;
                            render();
                            if (!devCode.isEmpty()) toast("Email non configurata sul server. Codice: " + devCode);
                            else toast("Codice inviato via email a " + email);
                        }
                    });
                } catch (final Exception e) {
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            setStatus("");
                            toast(e.getMessage());
                        }
                    });
                }
            }
        });
    }

    private void verify(final String email, final String code) {
        if (code.length() != 6) {
            toast("Il codice ha 6 cifre");
            return;
        }
        setStatus("Verifico…");
        backThread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject req = new JSONObject();
                    req.put("email", email);
                    req.put("code", code);
                    final JSONObject r = Cloud.call(CloudActivity.this, "/api/verify", req);
                    Cloud.setToken(CloudActivity.this, r.optString("token"));
                    Cloud.prefs(CloudActivity.this).edit().putString("cloud_email", email).apply();
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            setStatus("");
                            showCode = false;
                            toast("Account attivo");
                            selectTab("piano");
                        }
                    });
                } catch (final Exception e) {
                    ui.post(new Runnable() {
                        @Override
                        public void run() {
                            setStatus("");
                            toast(e.getMessage());
                        }
                    });
                }
            }
        });
    }
}
