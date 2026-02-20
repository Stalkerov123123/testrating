import * as cheerio from 'cheerio';

const BASE_URL = 'https://rating.vsuet.ru/web/Ved/Default.aspx';
const TIMEOUT_MS = 15000; // 15 секунд таймаут

export interface ParsedVed {
  faculty: string;
  groupName: string;
  course: number;
  year: string;
  semester: number;
  subject: string;
  vedType: string;
  isClosed: boolean;
  students: ParsedStudent[];
}

export interface ParsedStudent {
  gradebook: string;
  points1: number | null;
  points2: number | null;
  points3: number | null;
  points4: number | null;
  totalPoints: number | null;
  grade: string | null;
}

export interface FacultyInfo {
  name: string;
  code: string;
}

export interface GroupInfo {
  name: string;
  code: string;
  facultyCode: string;
}

// Проверка доступности сайта
export async function checkSiteAvailability(): Promise<{ available: boolean; message: string }> {
  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

    const response = await fetch(BASE_URL, {
      method: 'HEAD',
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (response.ok) {
      return { available: true, message: 'Сайт доступен' };
    } else {
      return { available: false, message: `Сайт вернул статус ${response.status}` };
    }
  } catch (error) {
    if (error instanceof Error) {
      if (error.name === 'AbortError') {
        return { available: false, message: 'Превышено время ожидания подключения' };
      }
      return { available: false, message: `Ошибка подключения: ${error.message}` };
    }
    return { available: false, message: 'Неизвестная ошибка при проверке сайта' };
  }
}

// Получение страницы с таймаутом
async function fetchPage(url: string, formData?: Record<string, string>): Promise<string> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      method: formData ? 'POST' : 'GET',
      headers: formData ? {
        'Content-Type': 'application/x-www-form-urlencoded',
      } : {},
      body: formData ? new URLSearchParams(formData).toString() : undefined,
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    return response.text();
  } catch (error) {
    clearTimeout(timeoutId);
    throw error;
  }
}

// Извлечение скрытых полей формы ASP.NET
function extractFormFields(html: string): Record<string, string> {
  const $ = cheerio.load(html);
  const fields: Record<string, string> = {};

  $('input[type="hidden"]').each((_, el) => {
    const name = $(el).attr('name');
    const value = $(el).attr('value') || '';
    if (name) {
      fields[name] = value;
    }
  });

  return fields;
}

// Парсинг списка факультетов
export async function parseFaculties(): Promise<FacultyInfo[]> {
  try {
    const html = await fetchPage(BASE_URL);
    const $ = cheerio.load(html);
    const faculties: FacultyInfo[] = [];

    // Находим выпадающий список факультетов
    const facultySelect = $('select[name*="Faculty"], select[id*="Faculty"], select[name*="fac"], select[id*="fac"]');
    
    facultySelect.find('option').each((_, el) => {
      const value = $(el).attr('value') || '';
      const text = $(el).text().trim();
      if (value && text && value !== '0' && value !== '') {
        faculties.push({ code: value, name: text });
      }
    });

    return faculties;
  } catch (error) {
    console.error('Error parsing faculties:', error);
    throw error;
  }
}

// Парсинг списка групп для факультета
export async function parseGroups(facultyCode: string): Promise<GroupInfo[]> {
  try {
    const html = await fetchPage(BASE_URL);
    const $ = cheerio.load(html);
    const formFields = extractFormFields(html);

    // Устанавливаем факультет и получаем группы
    formFields['__EVENTTARGET'] = '';
    formFields['__EVENTARGUMENT'] = '';
    
    // Имитируем выбор факультета
    const groupSelect = $('select[name*="Group"], select[id*="Group"], select[name*="grp"], select[id*="grp"]');
    const groups: GroupInfo[] = [];

    groupSelect.find('option').each((_, el) => {
      const value = $(el).attr('value') || '';
      const text = $(el).text().trim();
      if (value && text && value !== '0' && value !== '') {
        groups.push({ code: value, name: text, facultyCode });
      }
    });

    return groups;
  } catch (error) {
    console.error('Error parsing groups:', error);
    return [];
  }
}

// Парсинг ведомости
export async function parseVed(
  facultyCode: string,
  groupCode: string,
  year: string,
  semester: number
): Promise<ParsedVed[]> {
  try {
    const html = await fetchPage(BASE_URL);
    const $ = cheerio.load(html);
    const formFields = extractFormFields(html);

    // Формируем запрос для получения ведомости
    const vedUrl = `${BASE_URL}?faculty=${facultyCode}&group=${groupCode}&year=${year}&semester=${semester}`;
    const vedHtml = await fetchPage(vedUrl);
    const ved$ = cheerio.load(vedHtml);

    const veds: ParsedVed[] = [];

    // Ищем таблицу с результатами
    ved$('table').each((_, table) => {
      const rows = ved$(table).find('tr');
      if (rows.length < 2) return;

      // Проверяем заголовок таблицы
      const headerRow = rows.first();
      const headers: string[] = [];
      headerRow.find('th, td').each((_, cell) => {
        headers.push(ved$(cell).text().trim().toLowerCase());
      });

      // Ищем нужные колонки
      const gradebookIndex = headers.findIndex(h => h.includes('зачётк') || h.includes('зачетк') || h.includes('№') || h.includes('номер'));
      const pointsIndices = headers.map((h, i) => h.includes('кт') || h.includes('балл') ? i : -1).filter(i => i >= 0);
      const totalIndex = headers.findIndex(h => h.includes('итог') || h.includes('сумм'));
      const gradeIndex = headers.findIndex(h => h.includes('оценк') || h.includes('mark'));

      // Извлекаем данные ведомости из заголовка
      const vedInfo = extractVedInfo(ved$, table);

      const students: ParsedStudent[] = [];

      rows.slice(1).each((_, row) => {
        const cells = ved$(row).find('td');
        if (cells.length === 0) return;

        const student: ParsedStudent = {
          gradebook: '',
          points1: null,
          points2: null,
          points3: null,
          points4: null,
          totalPoints: null,
          grade: null,
        };

        if (gradebookIndex >= 0) {
          student.gradebook = cells.eq(gradebookIndex).text().trim();
        }

        if (pointsIndices.length > 0) {
          student.points1 = parseNumber(cells.eq(pointsIndices[0]).text());
        }
        if (pointsIndices.length > 1) {
          student.points2 = parseNumber(cells.eq(pointsIndices[1]).text());
        }
        if (pointsIndices.length > 2) {
          student.points3 = parseNumber(cells.eq(pointsIndices[2]).text());
        }
        if (pointsIndices.length > 3) {
          student.points4 = parseNumber(cells.eq(pointsIndices[3]).text());
        }

        if (totalIndex >= 0) {
          student.totalPoints = parseNumber(cells.eq(totalIndex).text());
        }

        if (gradeIndex >= 0) {
          student.grade = cells.eq(gradeIndex).text().trim();
        }

        // Проверяем валидность записи
        if (student.gradebook && student.gradebook.length > 0) {
          students.push(student);
        }
      });

      if (students.length > 0) {
        veds.push({
          ...vedInfo,
          students,
        });
      }
    });

    return veds;
  } catch (error) {
    console.error('Error parsing ved:', error);
    return [];
  }
}

// Извлечение информации о ведомости из таблицы
function extractVedInfo($: cheerio.CheerioAPI, table: cheerio.Element): Omit<ParsedVed, 'students'> {
  const $table = $(table);
  const prevHeaders = $table.prevAll('h1, h2, h3, h4, h5, h6, .header, .title');
  
  let faculty = '';
  let groupName = '';
  let subject = '';
  let vedType = '';
  let course = 1;
  let year = '';
  let semester = 1;
  let isClosed = false;

  if (prevHeaders.length > 0) {
    const headerText = $(prevHeaders.first()).text();
    
    const facultyMatch = headerText.match(/факультет[:\s]*([^\n,]+)/i);
    const groupMatch = headerText.match(/групп[аы][:\s]*([^\n,]+)/i);
    const subjectMatch = headerText.match(/предмет[:\s]*([^\n,]+)/i);
    const courseMatch = headerText.match(/курс[:\s]*(\d+)/i);
    const semesterMatch = headerText.match(/семестр[:\s]*(\d+)/i);
    const yearMatch = headerText.match(/(\d{4}[-\/]\d{4})/);
    const typeMatch = headerText.match(/(экзамен|зачёт|зачет|кп|курсовая|дифзачёт|дифзачет)/i);

    if (facultyMatch) faculty = facultyMatch[1].trim();
    if (groupMatch) groupName = groupMatch[1].trim();
    if (subjectMatch) subject = subjectMatch[1].trim();
    if (courseMatch) course = parseInt(courseMatch[1]);
    if (semesterMatch) semester = parseInt(semesterMatch[1]);
    if (yearMatch) year = yearMatch[1];
    if (typeMatch) vedType = typeMatch[1].toLowerCase();
  }

  const tableText = $table.text().toLowerCase();
  isClosed = tableText.includes('ведомость закрыта') || 
             tableText.includes('закрыта') ||
             !$table.find('input[type="text"]').length;

  return {
    faculty,
    groupName,
    course,
    year,
    semester,
    subject,
    vedType,
    isClosed,
  };
}

// Парсинг числа
function parseNumber(text: string): number | null {
  const num = parseInt(text.trim());
  return isNaN(num) ? null : num;
}

// Полный парсинг сайта
export async function fullParse(
  onProgress?: (message: string, current: number, total: number) => void
): Promise<{ veds: ParsedVed[]; errors: string[] }> {
  const veds: ParsedVed[] = [];
  const errors: string[] = [];

  try {
    // Сначала проверяем доступность сайта
    const availability = await checkSiteAvailability();
    if (!availability.available) {
      errors.push(`Сайт недоступен: ${availability.message}`);
      return { veds, errors };
    }

    onProgress?.('Получение списка факультетов...', 0, 100);
    const faculties = await parseFaculties();

    if (faculties.length === 0) {
      errors.push('Не удалось получить список факультетов. Возможно, структура сайта изменилась.');
      return { veds, errors };
    }

    const totalSteps = faculties.length;
    let currentStep = 0;

    for (const faculty of faculties) {
      currentStep++;
      onProgress?.(
        `Парсинг факультета: ${faculty.name}`,
        currentStep,
        totalSteps
      );

      try {
        const groups = await parseGroups(faculty.code);

        for (const group of groups) {
          try {
            const currentYear = new Date().getFullYear();
            const years = [
              `${currentYear - 1}-${currentYear}`,
              `${currentYear}-${currentYear + 1}`,
            ];

            for (const year of years) {
              for (const semester of [1, 2]) {
                try {
                  const groupVeds = await parseVed(
                    faculty.code,
                    group.code,
                    year,
                    semester
                  );
                  veds.push(...groupVeds);
                } catch (error) {
                  errors.push(
                    `Ошибка парсинга ${faculty.name}/${group.name}/${year}/${semester}: ${error}`
                  );
                }
              }
            }
          } catch (error) {
            errors.push(`Ошибка парсинга группы ${group.name}: ${error}`);
          }
        }
      } catch (error) {
        errors.push(`Ошибка парсинга факультета ${faculty.name}: ${error}`);
      }
    }

    onProgress?.('Парсинг завершён', totalSteps, totalSteps);
  } catch (error) {
    errors.push(`Критическая ошибка парсинга: ${error}`);
  }

  return { veds, errors };
}

// Демо-данные для тестирования
export function generateDemoData(): ParsedVed[] {
  const faculties = ['ИТ', 'Экономический', 'Механический', 'Химический', 'Строительный'];
  const groups = ['ИС-21', 'ИС-22', 'ПИ-21', 'ПИ-22', 'БМ-21', 'БМ-22'];
  const subjects = [
    'Программирование',
    'Базы данных',
    'Алгоритмы',
    'Математика',
    'Физика',
    'Английский язык',
  ];
  const vedTypes = ['экзамен', 'зачёт', 'КП'];

  const veds: ParsedVed[] = [];
  const currentYear = new Date().getFullYear();
  const year = `${currentYear - 1}-${currentYear}`;

  faculties.forEach((faculty) => {
    groups.forEach((groupName) => {
      subjects.forEach((subject) => {
        [1, 2].forEach((semester) => {
          vedTypes.slice(0, Math.floor(Math.random() * 3) + 1).forEach((vedType) => {
            const students: ParsedStudent[] = [];
            const studentCount = 15 + Math.floor(Math.random() * 15);

            for (let i = 0; i < studentCount; i++) {
              const gradebook = `${currentYear}${String(Math.floor(Math.random() * 9000) + 1000).padStart(4, '0')}`;
              const points1 = Math.floor(Math.random() * 30) + 1;
              const points2 = Math.floor(Math.random() * 30) + 1;
              const points3 = Math.floor(Math.random() * 40) + 1;
              const totalPoints = points1 + points2 + points3;

              let grade: string;
              if (vedType === 'зачёт') {
                grade = totalPoints >= 60 ? 'зачёт' : 'незачёт';
              } else {
                if (totalPoints >= 85) grade = '5';
                else if (totalPoints >= 70) grade = '4';
                else if (totalPoints >= 55) grade = '3';
                else grade = '2';
              }

              students.push({
                gradebook,
                points1,
                points2,
                points3,
                points4: null,
                totalPoints,
                grade,
              });
            }

            veds.push({
              faculty,
              groupName: `${groupName}-${Math.ceil(semester / 2)}`,
              course: Math.ceil(semester / 2),
              year,
              semester,
              subject,
              vedType,
              isClosed: Math.random() > 0.2,
              students,
            });
          });
        });
      });
    });
  });

  return veds;
}
