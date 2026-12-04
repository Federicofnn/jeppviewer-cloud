package it.fede.jeppviewer;

import android.app.Activity;
import android.content.Intent;
import android.view.View;
import android.widget.EditText;
import android.widget.TextView;

/**
 * Aggancia la schermata "Piano di volo / Tracker / Account" al pannello
 * impostazioni dell'app e porta la ricerca ICAO richiesta da li'.
 */
public final class CloudUi {

    private CloudUi() {}

    /**
     * Collega l'app alle due schermate: "Chart" (questa) e
     * "Piano di volo & Tracker" (CloudActivity).
     */
    public static void attach(final Activity a) {
        View.OnClickListener open = new View.OnClickListener() {
            @Override
            public void onClick(View view) {
                a.startActivity(new Intent(a, CloudActivity.class));
            }
        };
        // scheda in alto (accesso diretto, niente pannello impostazioni)
        bindTab(a, "tabFlight", open);
        // scorciatoia nel pannello impostazioni (resta disponibile)
        bindTab(a, "btnCloud", open);
    }

    private static void bindTab(Activity a, String name, View.OnClickListener l) {
        int id = a.getResources().getIdentifier(name, "id", a.getPackageName());
        if (id == 0) return;
        View v = a.findViewById(id);
        if (!(v instanceof TextView)) return;
        TextView b = (TextView) v;
        b.setOnClickListener(l);
    }

    /**
     * Se l'app e' stata aperta da CloudActivity con l'extra "search",
     * scrive l'ICAO nella casella di ricerca: parte subito la ricerca
     * e la lista delle chart dell'aeroporto.
     */
    public static void applyIntent(Activity a) {
        try {
            Intent it = a.getIntent();
            if (it == null) return;
            String q = it.getStringExtra("search");
            if (q == null || q.trim().isEmpty()) return;
            it.removeExtra("search");
            int id = a.getResources().getIdentifier("search", "id", a.getPackageName());
            if (id == 0) return;
            View v = a.findViewById(id);
            if (!(v instanceof EditText)) return;
            final EditText et = (EditText) v;
            final String query = q.trim().toUpperCase();
            et.post(new Runnable() {
                @Override
                public void run() {
                    et.setText(query);
                    et.setSelection(et.getText().length());
                }
            });
        } catch (Throwable ignored) {
        }
    }
}
