package it.fede.jeppviewer;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Client dell'account JeppViewer Cloud (stesso server del sito e del tracker).
 * Il token di sessione resta nelle preferenze: accesso permanente.
 */
public final class Cloud {

    public static final String DEFAULT_SERVER = "https://jeppviewer-cloud-xqeo6v.freebuff.site";
    private static final String UA = "JeppViewer-Android/1.0";

    private Cloud() {}

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("jepp", Context.MODE_PRIVATE);
    }

    public static String server(Context c) {
        String s = prefs(c).getString("cloud_url", DEFAULT_SERVER);
        return s == null || s.trim().isEmpty() ? DEFAULT_SERVER : s.trim().replaceAll("/+$", "");
    }

    public static void setServer(Context c, String s) {
        String v = s == null ? "" : s.trim().replaceAll("/+$", "");
        prefs(c).edit().putString("cloud_url", v.isEmpty() ? DEFAULT_SERVER : v).apply();
    }

    public static String token(Context c) {
        return prefs(c).getString("cloud_token", "");
    }

    public static void setToken(Context c, String t) {
        prefs(c).edit().putString("cloud_token", t == null ? "" : t).apply();
    }

    public static void logout(Context c) {
        prefs(c).edit().remove("cloud_token").apply();
    }

    public static boolean signedIn(Context c) {
        return token(c) != null && !token(c).isEmpty();
    }

    /** GET/POST verso il server; lancia IOException con il messaggio del server. */
    public static JSONObject call(Context c, String path, JSONObject body) throws IOException {
        HttpURLConnection con = null;
        try {
            con = (HttpURLConnection) new URL(server(c) + path).openConnection();
            con.setConnectTimeout(20000);
            con.setReadTimeout(30000);
            con.setRequestProperty("User-Agent", UA);
            con.setRequestProperty("Accept", "application/json");
            String t = token(c);
            if (t != null && !t.isEmpty()) con.setRequestProperty("Authorization", "Bearer " + t);

            if (body != null) {
                con.setRequestMethod("POST");
                con.setDoOutput(true);
                con.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                OutputStream os = con.getOutputStream();
                os.write(body.toString().getBytes("UTF-8"));
                os.flush();
                os.close();
            } else {
                con.setRequestMethod("GET");
            }

            int code = con.getResponseCode();
            InputStream is = code >= 400 ? con.getErrorStream() : con.getInputStream();
            String txt = read(is);

            JSONObject o;
            try {
                o = new JSONObject(txt);
            } catch (Exception e) {
                throw new IOException("Risposta non valida dal server (" + code + ")");
            }
            if (code >= 400 || !o.optBoolean("ok", true)) {
                String err = o.optString("error", null);
                throw new IOException(err == null || err.isEmpty() ? "Errore " + code : err);
            }
            return o;
        } finally {
            if (con != null) con.disconnect();
        }
    }

    private static String read(InputStream is) throws IOException {
        if (is == null) return "";
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = is.read(buf)) > 0) bos.write(buf, 0, n);
        is.close();
        return new String(bos.toByteArray(), "UTF-8");
    }

    /* ---------------------------- formattazioni --------------------------- */

    public static String dur(long sec) {
        if (sec <= 0) return "—";
        long h = sec / 3600, m = (sec % 3600) / 60;
        return h > 0 ? h + "h " + String.format("%02d", m) + "m" : m + "m";
    }

    public static String num(double v) {
        return Math.round(v) + "";
    }
}
