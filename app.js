const defaultProfile = [
  {
    id: 'nucamp',
    name: 'Nucamp',
    role: 'Instructor Contractor',
    dates: 'Jan 2020 – Jan 2022',
    accent: '#59d0c0',
    side: 'left',
    bullets: [
      'Taught full-stack web development using React, Tailwind CSS, Ruby on Rails, PostgreSQL, and modern JS/TS best practices.',
      'Mentored students on component architecture, state management, REST/GraphQL APIs, and deployment workflows.',
      'Built practical training pathways for production-level software delivery and team collaboration.'
    ]
  },
  {
    id: 'contractor',
    name: 'Government Contractor',
    role: 'Ruby on Rails Developer',
    dates: '2022',
    accent: '#9b8dff',
    side: 'right',
    bullets: [
      'Developed secure Ruby on Rails applications with PostgreSQL, Redis, and Sidekiq in classified environments.',
      'Implemented REST and GraphQL APIs, authentication flows, and compliance-driven features for government requirements.',
      'Used Docker to standardize development and deployment across secure project environments.'
    ]
  },
  {
    id: 'wp',
    name: 'The Washington Post',
    role: 'Software Engineer (Contract)',
    dates: 'Feb 2020 – May 2020',
    accent: '#9b8dff',
    side: 'left',
    bullets: [
      'Contributed to high-traffic production applications using modern frontend and backend tools.',
      'Helped maintain performance, reliability, and rapid iteration in a fast-paced media environment.',
      'Collaborated across product and engineering teams to ship robust digital experiences.'
    ]
  },
  {
    id: 'crowdwork',
    name: 'Crowdwork',
    role: 'React Developer (Contract)',
    dates: 'Sep 2019 – Jan 2020',
    accent: '#efc96d',
    side: 'right',
    bullets: [
      'Built responsive, high-performance UIs with React, Redux, and Tailwind CSS.',
      'Integrated front-end apps with backend APIs while improving accessibility and cross-browser consistency.',
      'Focused on reusable components and streamlined user journeys for production usage.'
    ]
  },
  {
    id: 'projectz-lead',
    name: 'Project Z',
    role: 'Development Team Lead',
    dates: 'Jul 2019 – Sep 2019',
    accent: '#efc96d',
    side: 'left',
    bullets: [
      'Led a development team in delivering full-stack features using Ruby on Rails and React.',
      'Aligned engineering work with agile delivery, code quality, and product goals.',
      'Improved team coordination, release practices, and dependable implementation quality.'
    ]
  },
  {
    id: 'projectz-dev',
    name: 'Project Z',
    role: 'Ruby on Rails Developer (Part-time)',
    dates: 'Jun 2018 – Nov 2018',
    accent: '#59d0c0',
    side: 'right',
    bullets: [
      'Delivered backend enhancements in Ruby on Rails with PostgreSQL and Phabricator issue management.',
      'Implemented scalable features, background job processing, and database optimizations.',
      'Supported Wikimedia Foundation-related work with reliable, maintainable engineering practices.'
    ]
  },
  {
    id: 'freelance',
    name: 'Elance / Upwork',
    role: 'Web Developer',
    dates: '2017 – Present',
    accent: '#9b8dff',
    side: 'left',
    bullets: [
      'Developed custom web solutions applying React, Ruby on Rails, and full-stack delivery best practices.',
      'Worked across multiple client engagements to create maintainable digital products.',
      'Balanced product velocity with architecture, quality, and communication requirements.'
    ]
  },
  {
    id: 'wordpress',
    name: 'Self-Employed',
    role: 'CMS Developer',
    dates: 'Sep 2015 – Jan 2017',
    accent: '#59d0c0',
    side: 'right',
    bullets: [
      'Built and extended WordPress plugins and custom CMS features using PHP and modern JavaScript.',
      'Created responsive interfaces and tailored functionality for client-driven project requirements.',
      'Improved site flexibility, maintenance, and content workflows for diverse deployments.'
    ]
  },
  {
    id: 'automation',
    name: 'Self-Employed',
    role: 'Automation Developer',
    dates: 'Jun 2015 – Jun 2016',
    accent: '#efc96d',
    side: 'left',
    bullets: [
      'Designed and maintained high-speed automation systems integrating backend scripting with web technologies.',
      'Improved operational efficiency and reliable task execution through iterative tooling.',
      'Built systems that scaled across repeated, data-heavy operational workflows.'
    ]
  }
];

const STORAGE_KEY = 'spinfoam-digital-cv';

function loadProfile() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return defaultProfile;

  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length) return parsed;
  } catch (error) {
    console.warn('Unable to parse saved profile data:', error);
  }

  return defaultProfile;
}

let profile = loadProfile();

function persistProfile() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
}

function formatTextArea(items) {
  return items.map((item) => item.trim()).filter(Boolean).join('\n');
}

function ensureProfileShape(data) {
  return data.map((entry) => ({
    ...entry,
    bullets: Array.isArray(entry.bullets) ? entry.bullets : [String(entry.bullets || '')]
  }));
}

function renderSvg() {
  const svg = document.getElementById('experience-svg');
  if (!svg) return;

  const background = `
    <rect x="0" y="0" width="1100" height="900" fill="transparent"/>
    <line x1="550" y1="40" x2="550" y2="860" stroke="rgba(158,192,207,0.18)" stroke-width="2" />
    <circle cx="550" cy="20" r="12" fill="#59d0c0" opacity="0.9" />
    <circle cx="550" cy="880" r="12" fill="#9b8dff" opacity="0.8" />
  `;

  const cards = profile
    .map((company, index) => {
      const x = company.side === 'left' ? 130 : 610;
      const y = 90 + index * 78;
      const textColor = company.accent;
      const mappedBullets = company.bullets.slice(0, 3);
      const bulletMarkup = mappedBullets
        .map((bullet, bulletIndex) => {
          const bulletY = 108 + bulletIndex * 18;
          return `
            <text x="24" y="${bulletY}" fill="rgba(237,246,255,0.85)" font-size="11.3" font-weight="500">• ${bullet.length > 42 ? bullet.slice(0, 42).trim() + '…' : bullet}</text>
          `;
        })
        .join('');

      const title = company.name.length > 18 ? company.name.slice(0, 18) + '…' : company.name;
      const role = company.role.length > 24 ? company.role.slice(0, 24) + '…' : company.role;

      return `
        <g transform="translate(${x}, ${y})">
          <path d="M 0 0 H 330 V 122 H 0 Z" fill="rgba(9,17,24,0.68)" stroke="${company.accent}" stroke-width="1.2" rx="16"/>
          <rect x="0" y="0" width="330" height="22" rx="16" fill="${company.accent}" opacity="0.16" />
          <circle cx="20" cy="11" r="5.5" fill="${company.accent}" />
          <text x="36" y="16" fill="${textColor}" font-size="12" font-weight="700">${company.dates}</text>
          <text x="18" y="42" fill="#edf6ff" font-size="18" font-weight="800">${title}</text>
          <text x="18" y="62" fill="${textColor}" font-size="11.5" font-weight="700" letter-spacing="0.04em">${role}</text>
          ${bulletMarkup}
        </g>
      `;
    })
    .join('');

  svg.innerHTML = background + cards;
}

function renderEditor() {
  const editorGrid = document.getElementById('editor-grid');
  if (!editorGrid) return;

  editorGrid.innerHTML = profile
    .map(
      (company) => `
        <article class="editor-card">
          <h4>${company.name}</h4>
          <span class="card-meta">${company.role} • ${company.dates}</span>
          <textarea data-company-id="${company.id}" aria-label="Edit ${company.name} contribution notes">${formatTextArea(company.bullets)}</textarea>
        </article>
      `
    )
    .join('');
}

function updateCompanyFromInput(companyId) {
  const textarea = document.querySelector(`textarea[data-company-id="${companyId}"]`);
  if (!textarea) return;

  const entries = textarea.value
    .split('\n')
    .map((line) => line.replace(/^[-•]\s*/, '').trim())
    .filter(Boolean);

  profile = profile.map((company) => {
    if (company.id !== companyId) return company;
    return { ...company, bullets: entries.length ? entries.slice(0, 3) : company.bullets };
  });

  persistProfile();
  renderSvg();
}

function resetProfile() {
  profile = ensureProfileShape(defaultProfile);
  persistProfile();
  renderEditor();
  renderSvg();
}

const saveButton = document.getElementById('save-edits');
if (saveButton) {
  saveButton.addEventListener('click', () => {
    document.querySelectorAll('textarea[data-company-id]').forEach((textarea) => {
      updateCompanyFromInput(textarea.dataset.companyId);
    });
  });
}

const resetButton = document.getElementById('reset-edits');
if (resetButton) {
  resetButton.addEventListener('click', () => {
    resetProfile();
  });
}

document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === 's') {
    event.preventDefault();
    document.querySelectorAll('textarea[data-company-id]').forEach((textarea) => {
      updateCompanyFromInput(textarea.dataset.companyId);
    });
  }
});

profile = ensureProfileShape(profile);
renderSvg();
renderEditor();
