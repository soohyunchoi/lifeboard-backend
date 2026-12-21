/* Generated from contract/render-payload.schema.json. Do not edit; run npm run gen:types. */

export type Deg = number;
export type Compass =
  "N" | "NNE" | "NE" | "ENE" | "E" | "ESE" | "SE" | "SSE" | "S" | "SSW" | "SW" | "WSW" | "W" | "WNW" | "NW" | "NNW";
export type Call = "DON'T BOTHER" | "WORTH A LOOK" | "GO SURF" | "FIRING" | "ALL-TIME";

/**
 * Everything the renderer needs. Collectors produce it, the renderer consumes only this. Strings are display-ready (already formatted/uppercased) unless noted.
 */
export interface Inky133SurfDashboardRenderPayloadV1 {
  version: 1;
  generated_at: string;
  /**
   * Which wave model the forecast-derived fields (week, best window, buoy check comparison) come from: euro = ECMWF, us = NOAA GFS-Wave / WaveWatch III (button D). Observation fields are the same in both.
   */
  forecast_model?: "euro" | "us";
  spot: {
    /**
     * Which surf spot this payload is for (button B tap switches spots). The map always shows every spot; this one gets the solid red pin, the others a faded one.
     */
    id?: "b90" | "b67";
    /**
     * Short spot code for panel titles, e.g. B90, B67.
     */
    short?: string;
    name: string;
    subtitle?: string;
    lat: number;
    lon: number;
    shore_normal_deg: Deg;
  };
  header: {
    date_label: string;
    time_label: string;
    next_refresh: string;
    live: boolean;
    [k: string]: unknown;
  };
  now: {
    as_of?: string;
    /**
     * @minItems 2
     * @maxItems 2
     */
    surf_ft: [number, number];
    descriptor: string;
    /**
     * @minItems 1
     * @maxItems 3
     */
    swells:
      | [
          {
            role: "PRIMARY" | "SECONDARY" | "WIND WAVE";
            ht_ft: number;
            period_s: number;
            dir_deg: Deg;
            compass: Compass;
            [k: string]: unknown;
          }
        ]
      | [
          {
            role: "PRIMARY" | "SECONDARY" | "WIND WAVE";
            ht_ft: number;
            period_s: number;
            dir_deg: Deg;
            compass: Compass;
            [k: string]: unknown;
          },
          {
            role: "PRIMARY" | "SECONDARY" | "WIND WAVE";
            ht_ft: number;
            period_s: number;
            dir_deg: Deg;
            compass: Compass;
            [k: string]: unknown;
          }
        ]
      | [
          {
            role: "PRIMARY" | "SECONDARY" | "WIND WAVE";
            ht_ft: number;
            period_s: number;
            dir_deg: Deg;
            compass: Compass;
            [k: string]: unknown;
          },
          {
            role: "PRIMARY" | "SECONDARY" | "WIND WAVE";
            ht_ft: number;
            period_s: number;
            dir_deg: Deg;
            compass: Compass;
            [k: string]: unknown;
          },
          {
            role: "PRIMARY" | "SECONDARY" | "WIND WAVE";
            ht_ft: number;
            period_s: number;
            dir_deg: Deg;
            compass: Compass;
            [k: string]: unknown;
          }
        ];
    wind: {
      mph: number;
      gust_mph?: number;
      dir_deg: Deg;
      compass: Compass;
      relation: "offshore" | "cross-shore" | "onshore";
      [k: string]: unknown;
    };
    tide: {
      ft: number;
      trend: "rising" | "falling";
      next: {
        type?: "HI" | "LO";
        time?: string;
        ft?: number;
        [k: string]: unknown;
      };
      [k: string]: unknown;
    };
    water_f: number;
    wetsuit: string;
    wetsuit_extra?: string;
    air_f: number;
    feels_f: number;
    sky: string;
    call: Call;
    call_note: string;
    best_window: {
      label: string;
      note: string;
      [k: string]: unknown;
    };
    buoy_check: string;
    [k: string]: unknown;
  };
  map: {
    swell_from_deg: Deg;
    wind_from_deg: Deg;
    wind_mph?: number;
    swell_period_s?: number;
    swell_label: string;
    wind_label: string;
    /**
     * Swell direction by depth for the map's arrows (Snell refraction toward this spot's shore normal), deepest first. Deeper than the deepest row the swell has its open-ocean direction, map.swell_from_deg.
     *
     * @maxItems 32
     */
    refraction_profile?: {
      depth_m: number;
      /**
       * Wave direction off the shore normal at this depth; negative = east of the normal.
       */
      angle_off_normal_deg?: number;
      arrow_from_deg: Deg;
    }[];
    [k: string]: unknown;
  };
  tide: {
    station?: string;
    /**
     * Hourly ft above MLLW, 00:00..24:00 local.
     *
     * @minItems 25
     * @maxItems 25
     */
    curve_ft: [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number
    ];
    now_hour: number;
    now_ft: number;
    extremes: {
      type: "HI" | "LO";
      hour: number;
      ft: number;
      label: string;
      [k: string]: unknown;
    }[];
    sun: {
      first_light: string;
      sunrise: string;
      sunset: string;
      last_light: string;
      [k: string]: unknown;
    };
    /**
     * @maxItems 4
     */
    next:
      | []
      | [
          {
            type: "HI" | "LO";
            time: string;
            detail: string;
            [k: string]: unknown;
          }
        ]
      | [
          {
            type: "HI" | "LO";
            time: string;
            detail: string;
            [k: string]: unknown;
          },
          {
            type: "HI" | "LO";
            time: string;
            detail: string;
            [k: string]: unknown;
          }
        ]
      | [
          {
            type: "HI" | "LO";
            time: string;
            detail: string;
            [k: string]: unknown;
          },
          {
            type: "HI" | "LO";
            time: string;
            detail: string;
            [k: string]: unknown;
          },
          {
            type: "HI" | "LO";
            time: string;
            detail: string;
            [k: string]: unknown;
          }
        ]
      | [
          {
            type: "HI" | "LO";
            time: string;
            detail: string;
            [k: string]: unknown;
          },
          {
            type: "HI" | "LO";
            time: string;
            detail: string;
            [k: string]: unknown;
          },
          {
            type: "HI" | "LO";
            time: string;
            detail: string;
            [k: string]: unknown;
          },
          {
            type: "HI" | "LO";
            time: string;
            detail: string;
            [k: string]: unknown;
          }
        ];
    /**
     * Display name of the tide station, e.g. E ROCKAWAY INLET.
     */
    station_name?: string;
    [k: string]: unknown;
  };
  /**
   * @minItems 7
   * @maxItems 7
   */
  week: [
    {
      dow: string;
      date: string;
      am: {
        surf: string;
        wind: string;
        call: Call;
      };
      pm: {
        surf: string;
        wind: string;
        call: Call;
      };
    },
    {
      dow: string;
      date: string;
      am: {
        surf: string;
        wind: string;
        call: Call;
      };
      pm: {
        surf: string;
        wind: string;
        call: Call;
      };
    },
    {
      dow: string;
      date: string;
      am: {
        surf: string;
        wind: string;
        call: Call;
      };
      pm: {
        surf: string;
        wind: string;
        call: Call;
      };
    },
    {
      dow: string;
      date: string;
      am: {
        surf: string;
        wind: string;
        call: Call;
      };
      pm: {
        surf: string;
        wind: string;
        call: Call;
      };
    },
    {
      dow: string;
      date: string;
      am: {
        surf: string;
        wind: string;
        call: Call;
      };
      pm: {
        surf: string;
        wind: string;
        call: Call;
      };
    },
    {
      dow: string;
      date: string;
      am: {
        surf: string;
        wind: string;
        call: Call;
      };
      pm: {
        surf: string;
        wind: string;
        call: Call;
      };
    },
    {
      dow: string;
      date: string;
      am: {
        surf: string;
        wind: string;
        call: Call;
      };
      pm: {
        surf: string;
        wind: string;
        call: Call;
      };
    }
  ];
  todos: {
    source?: string;
    /**
     * @maxItems 4
     */
    today:
      | []
      | [
          {
            title: string;
            area: string;
            done: boolean;
            due_today: boolean;
          }
        ]
      | [
          {
            title: string;
            area: string;
            done: boolean;
            due_today: boolean;
          },
          {
            title: string;
            area: string;
            done: boolean;
            due_today: boolean;
          }
        ]
      | [
          {
            title: string;
            area: string;
            done: boolean;
            due_today: boolean;
          },
          {
            title: string;
            area: string;
            done: boolean;
            due_today: boolean;
          },
          {
            title: string;
            area: string;
            done: boolean;
            due_today: boolean;
          }
        ]
      | [
          {
            title: string;
            area: string;
            done: boolean;
            due_today: boolean;
          },
          {
            title: string;
            area: string;
            done: boolean;
            due_today: boolean;
          },
          {
            title: string;
            area: string;
            done: boolean;
            due_today: boolean;
          },
          {
            title: string;
            area: string;
            done: boolean;
            due_today: boolean;
          }
        ];
    /**
     * @maxItems 2
     */
    evening:
      | []
      | [
          {
            title: string;
            area: string;
            done: boolean;
            due_today: boolean;
          }
        ]
      | [
          {
            title: string;
            area: string;
            done: boolean;
            due_today: boolean;
          },
          {
            title: string;
            area: string;
            done: boolean;
            due_today: boolean;
          }
        ];
    [k: string]: unknown;
  };
  theme: {
    background:
      | "none"
      | "swell-lines"
      | "dithered-dawn"
      | "outrun"
      | "midnight"
      | "aurora"
      | "model-run"
      | "aerial-shore"
      | "riso-curl"
      | "sun-rays"
      | "marine-layer"
      | "noreaster"
      | "vapor";
    mode: "day" | "night";
    [k: string]: unknown;
  };
  footer: {
    sources: string;
    updated: string;
    next: string;
    [k: string]: unknown;
  };
}
